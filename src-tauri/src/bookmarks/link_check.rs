//! Finding the bookmarks that no longer lead anywhere.
//!
//! A bookmark list of any age is partly a list of pages that have gone. They
//! are indistinguishable from the working ones until clicked, so they
//! accumulate, and the only way to find them is to click every one.
//!
//! ## Being a considerate client
//!
//! This sends a request to every site somebody has bookmarked, which is a
//! small crawl, and it is worth behaving like one:
//!
//! * **`HEAD` first, `GET` only if that fails.** A `HEAD` transfers no body,
//!   which is the whole page saved per bookmark. But a fair number of servers
//!   answer `HEAD` with 405 or 501 while serving `GET` perfectly well, and
//!   reporting those as broken would be worse than useless — it would be
//!   confidently wrong about pages that work.
//! * **A concurrency limit.** Unbounded, a thousand bookmarks means a
//!   thousand simultaneous connections: enough to look like an attack to a
//!   host with several of them, and enough to saturate a modest connection.
//! * **A short timeout.** The answer for a host that never responds is "could
//!   not be reached", and waiting a full minute to say so is not a better
//!   answer.
//!
//! ## What counts as broken, and what deliberately does not
//!
//! Only 404 and 410 — the two codes that mean *this page is gone*, one
//! permanently and one merely absent. Everything else is reported as its own
//! kind of unknown:
//!
//! * **401/403** are alive and asking who you are. A bookmarked page behind a
//!   login is not a dead link, and deleting it would lose exactly the ones
//!   worth keeping.
//! * **429 and 5xx** are the server having a moment. Today's outage is not a
//!   reason to delete a bookmark.
//! * **A connection failure** may as easily be this machine's network as the
//!   far end's. Saying "could not be reached" is honest; saying "broken" is
//!   not.
//!
//! The distinction matters because the natural next step after this list is
//! deleting what is on it. Anything reported as broken must actually be
//! gone.

use std::net::{IpAddr, Ipv6Addr};
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tokio::sync::Semaphore;

/// Simultaneous requests. Chosen to be brisk over a slow link without
/// looking like a flood to any one host.
const CONCURRENCY: usize = 8;

/// Long enough for a slow server, short enough that a whole list finishes.
const TIMEOUT: Duration = Duration::from_secs(10);

/// Above this a check stops being a maintenance task and becomes a crawl.
const MAX_CHECKED: usize = 2000;

/// What a single bookmark's check found.
#[derive(Clone, Copy, Serialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "kebab-case")]
pub enum LinkStatus {
    /// Answered, and the page is there.
    Ok,
    /// 404 or 410 — the page is gone. The only status this offers to delete.
    Gone,
    /// Answered, but with something that is neither "here" nor "gone":
    /// needs a login, rate-limited, server error.
    Unclear,
    /// No answer at all — DNS, TLS, timeout, or this machine being offline.
    Unreachable,
}

#[derive(Clone, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LinkCheckResult {
    pub id: String,
    pub url: String,
    pub title: String,
    pub status: LinkStatus,
    /// The HTTP code, when there was one — the difference between "403" and
    /// "503" is what makes an `Unclear` result actionable.
    pub http_status: Option<u16>,
}

/// Maps an HTTP status to a verdict. Split out from the request so the
/// policy — which is the part with judgement in it — can be tested without a
/// network.
pub fn classify(status: u16) -> LinkStatus {
    match status {
        404 | 410 => LinkStatus::Gone,
        200..=399 => LinkStatus::Ok,
        _ => LinkStatus::Unclear,
    }
}

/// Whether `host` is a literal address this should refuse to probe: loopback,
/// link-local, or a private (RFC 1918 / unique-local) range — the shapes a
/// cloud metadata endpoint (`169.254.169.254`) or a home-router admin page
/// live at. A bookmarks *import* is attacker-controlled input (a Netscape
/// HTML file from anywhere), and this check is what stops "check bookmark
/// links" from being turned into a one-click internal-network probe.
///
/// This only catches a literal IP in the URL. A hostname that *resolves* to
/// one of these ranges (DNS rebinding) is not caught here — reqwest's
/// resolver would have to be replaced to close that too, and the bookmarks
/// this runs against are a fixed list the user already curated, not
/// attacker-supplied hostnames picked per request.
fn is_disallowed_host(host: &str) -> bool {
    let name = host.trim_end_matches('.').to_ascii_lowercase();
    // `localhost` and everything under it is the loopback interface by name.
    if name == "localhost" || name.ends_with(".localhost") {
        return true;
    }
    let Ok(ip) = name
        .trim_start_matches('[')
        .trim_end_matches(']')
        .parse::<IpAddr>()
    else {
        return false;
    };
    match ip {
        IpAddr::V4(v4) => is_disallowed_v4(v4),
        IpAddr::V6(v6) => {
            // `::ffff:127.0.0.1` is the same machine as `127.0.0.1`.
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_disallowed_v4(mapped);
            }
            v6.is_loopback() || v6.is_unspecified() || is_unique_local_or_link_local(&v6)
        }
    }
}

fn is_disallowed_v4(v4: std::net::Ipv4Addr) -> bool {
    let [a, b, ..] = v4.octets();
    v4.is_loopback()
        || v4.is_link_local()
        || v4.is_private()
        || v4.is_unspecified()
        || v4.is_broadcast()
        // 0.0.0.0/8, "this network"
        || a == 0
        // 100.64.0.0/10, carrier-grade NAT (also where some VPNs live)
        || (a == 100 && (64..=127).contains(&b))
}

/// `Ipv6Addr::is_unique_local`/`is_unicast_link_local` are still unstable, so
/// the two ranges they'd cover (`fc00::/7`, `fe80::/10`) are checked by hand.
fn is_unique_local_or_link_local(v6: &Ipv6Addr) -> bool {
    let segment = v6.segments()[0];
    (segment & 0xfe00) == 0xfc00 || (segment & 0xffc0) == 0xfe80
}

/// Checks one URL, falling back to `GET` where `HEAD` is refused.
async fn check_one(client: &reqwest::Client, url: &str) -> (LinkStatus, Option<u16>) {
    match client.head(url).send().await {
        Ok(response) => {
            let code = response.status().as_u16();
            if code == 405 || code == 501 {
                return match client.get(url).send().await {
                    Ok(response) => {
                        let code = response.status().as_u16();
                        (classify(code), Some(code))
                    }
                    Err(_) => (LinkStatus::Unreachable, None),
                };
            }
            (classify(code), Some(code))
        }
        Err(error) if error.is_timeout() || error.is_connect() || error.is_request() => {
            (LinkStatus::Unreachable, None)
        }
        Err(_) => (LinkStatus::Unreachable, None),
    }
}

/// Checks every bookmark, concurrently but politely.
///
/// Takes `(id, url, title)` triples rather than `Bookmark`s so it does not
/// have to hold the bookmark lock across an await, and so the tests can
/// drive it without a store.
pub async fn check_all(bookmarks: Vec<(String, String, String)>) -> Vec<LinkCheckResult> {
    let Ok(client) = reqwest::Client::builder()
        .timeout(TIMEOUT)
        .user_agent(concat!(
            "Drift/",
            env!("CARGO_PKG_VERSION"),
            " (link check)"
        ))
        // A redirect is already `classify`d as `Ok` without being followed —
        // 3xx falls in the 200..=399 arm — so turning redirects off costs no
        // accuracy. It does close the follow-up half of the SSRF surface: a
        // URL that passes `is_disallowed_host` (an ordinary public site)
        // could otherwise 302 a HEAD/GET straight at a private address.
        .redirect(reqwest::redirect::Policy::none())
        .build()
    else {
        return Vec::new();
    };

    let client = Arc::new(client);
    let permits = Arc::new(Semaphore::new(CONCURRENCY));
    let mut tasks = tokio::task::JoinSet::new();

    for (id, url, title) in bookmarks.into_iter().take(MAX_CHECKED) {
        if !(url.starts_with("http://") || url.starts_with("https://")) {
            continue;
        }
        if reqwest::Url::parse(&url)
            .ok()
            .and_then(|u| u.host_str().map(is_disallowed_host))
            .unwrap_or(true)
        {
            continue;
        }
        let client = client.clone();
        let permits = permits.clone();
        tasks.spawn(async move {
            let _permit = permits.acquire().await.ok()?;
            let (status, http_status) = check_one(&client, &url).await;
            Some(LinkCheckResult {
                id,
                url,
                title,
                status,
                http_status,
            })
        });
    }

    let mut results = Vec::new();
    while let Some(joined) = tasks.join_next().await {
        if let Ok(Some(result)) = joined {
            results.push(result);
        }
    }
    results.sort_by_key(|r| match r.status {
        LinkStatus::Gone => 0,
        LinkStatus::Unreachable => 1,
        LinkStatus::Unclear => 2,
        LinkStatus::Ok => 3,
    });
    results
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_two_codes_that_mean_gone_are_reported_as_gone() {
        assert_eq!(classify(404), LinkStatus::Gone);
        assert_eq!(classify(410), LinkStatus::Gone);
    }

    #[test]
    fn a_page_behind_a_login_is_not_a_dead_link() {
        assert_eq!(classify(401), LinkStatus::Unclear);
        assert_eq!(classify(403), LinkStatus::Unclear);
    }

    #[test]
    fn a_server_having_a_bad_day_is_not_a_dead_link() {
        assert_eq!(classify(429), LinkStatus::Unclear);
        assert_eq!(classify(500), LinkStatus::Unclear);
        assert_eq!(classify(503), LinkStatus::Unclear);
    }

    #[test]
    fn ordinary_success_and_redirects_are_fine() {
        assert_eq!(classify(200), LinkStatus::Ok);
        assert_eq!(classify(204), LinkStatus::Ok);
        assert_eq!(classify(301), LinkStatus::Ok);
    }

    #[test]
    fn metadata_and_private_addresses_are_refused() {
        for host in [
            "169.254.169.254",
            "127.0.0.1",
            "10.0.0.1",
            "192.168.1.1",
            "172.16.0.1",
            "0.0.0.0",
            "::1",
            "fe80::1",
            "fc00::1",
            "localhost",
            "LocalHost.",
            "api.localhost",
            "[::ffff:127.0.0.1]",
            "::ffff:169.254.169.254",
            "100.64.0.1",
            "0.1.2.3",
        ] {
            assert!(is_disallowed_host(host), "{host} should be refused");
        }
    }

    #[test]
    fn ordinary_public_addresses_are_allowed() {
        for host in ["example.com", "93.184.216.34", "2606:2800:220:1::1"] {
            assert!(!is_disallowed_host(host), "{host} should be allowed");
        }
    }

    #[tokio::test]
    async fn a_bookmark_pointed_at_the_metadata_endpoint_is_never_requested() {
        let results = check_all(vec![(
            "1".into(),
            "http://169.254.169.254/latest/meta-data/".into(),
            "Metadata".into(),
        )])
        .await;
        assert!(results.is_empty());
    }

    #[tokio::test]
    async fn nothing_checkable_yields_nothing_rather_than_hanging() {
        let results = check_all(vec![
            (
                "1".into(),
                "javascript:alert(1)".into(),
                "A bookmarklet".into(),
            ),
            ("2".into(), "browser://newtab".into(), "Internal".into()),
        ])
        .await;

        assert!(results.is_empty());
    }
}
