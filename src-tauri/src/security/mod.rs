use parking_lot::RwLock;
use std::collections::HashSet;
use std::path::Path;
use std::time::Duration;

#[cfg(windows)]
pub mod cleanup;
pub mod warning_page;

/// Community-maintained, keyless threat-intel feeds — no Google Safe
/// Browsing-style API key is required for either of these, unlike the live
/// lookup APIs the feature was originally scoped around.
///
/// - URLhaus (abuse.ch): malware *distribution* domains, hosts-file format
///   (`0.0.0.0 baddomain.example`).
/// - OpenPhish: verified phishing URLs, one full URL per line — only the
///   host is kept.
///
/// Both are fetched once (cached like the adblock filter lists) rather than
/// queried live per-navigation: nothing about a visited URL ever leaves this
/// device for this feature, which is the whole point of choosing an offline
/// list over a live reputation API.
const LIST_URLS: &[&str] = &[
    "https://urlhaus.abuse.ch/downloads/hostfile/",
    "https://openphish.com/feed.txt",
];

/// Largest response accepted for a single list — mirrors
/// `adblock::filter_lists::MAX_LIST_BYTES`'s reasoning.
const MAX_LIST_BYTES: usize = 16 * 1024 * 1024;

/// Set of known-malicious hostnames, checked against top-level navigations
/// only (see `adblock::webview_filter`) when
/// `Settings::phishing_protection_enabled` is on. Structurally identical to
/// `adblock::engine::AdblockEngine`'s rule storage — a wholesale-swapped
/// `RwLock` — just holding plain hostnames instead of parsed filter rules.
#[derive(Default)]
pub struct ThreatList {
    domains: RwLock<HashSet<String>>,
    /// Hosts the user clicked "Continue anyway" for (see
    /// `warning_page::render` and `commands::security::bypass_threat_warning`).
    /// Process-wide and in-memory only — clicking through in one tab silences
    /// the warning for that host everywhere for the rest of this run, not
    /// forever and not just in that tab. A per-navigation bypass (what
    /// Chrome does) would need per-request state threaded through the
    /// WebResourceRequested handler; this simpler, coarser bypass was judged
    /// good enough for a self-hosted list the user already opted into.
    bypassed: RwLock<HashSet<String>>,
}

impl ThreatList {
    pub fn empty() -> Self {
        Self::default()
    }

    /// True if `host` — or any parent domain of it — is on the list.
    ///
    /// An exact-match-only check was trivially evaded by the thing it is
    /// meant to stop: these feeds list registrable domains (URLhaus's hosts
    /// file gives `bad.example`), while the actual malware/phishing URL a
    /// user is sent to is very often on a subdomain (`login.bad.example`,
    /// `www.bad.example`). Walking up the labels closes that without
    /// needing a public-suffix list; it stops while at least two labels
    /// remain, so a bare TLD is never tested.
    pub fn is_listed(&self, host: &str) -> bool {
        let host = host.trim_end_matches('.').to_ascii_lowercase();
        let domains = self.domains.read();
        let mut candidate = host.as_str();
        loop {
            if domains.contains(candidate) {
                return true;
            }
            match candidate.split_once('.') {
                Some((_, rest)) if rest.contains('.') => candidate = rest,
                _ => return false,
            }
        }
    }

    pub fn is_bypassed(&self, host: &str) -> bool {
        self.bypassed.read().contains(host)
    }

    pub fn bypass(&self, host: &str) {
        self.bypassed.write().insert(host.to_string());
    }

    pub fn len(&self) -> usize {
        self.domains.read().len()
    }

    /// Parses combined list text (hosts-file lines and/or bare URLs, one per
    /// line, in any mix) into the domain set, replacing whatever was there.
    pub fn replace_domains(&self, text: &str) {
        let mut domains = HashSet::new();
        for line in text.lines() {
            if let Some(host) = extract_host(line) {
                domains.insert(host);
            }
        }
        *self.domains.write() = domains;
    }
}

/// Pulls a hostname out of one line of either source format. Returns `None`
/// for comments, blank lines, and anything that doesn't parse — a
/// permissive parser here would risk silently blocklisting garbage.
fn extract_host(line: &str) -> Option<String> {
    let line = line.trim();
    if line.is_empty() || line.starts_with('#') || line.starts_with('!') {
        return None;
    }

    // Address and host are separated by any whitespace: URLhaus uses a tab.
    let mut fields = line.split_whitespace();
    if let Some("0.0.0.0" | "127.0.0.1") = fields.next() {
        return normalize_host(fields.next()?);
    }

    if line.contains("://") {
        let parsed = tauri::Url::parse(line).ok()?;
        return parsed.host_str().and_then(normalize_host);
    }

    None
}

fn normalize_host(host: &str) -> Option<String> {
    let host = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() || host == "localhost" || host == "0.0.0.0" {
        None
    } else {
        Some(host)
    }
}

fn count_host_lines(body: &str) -> usize {
    body.lines().filter(|l| extract_host(l).is_some()).count()
}

/// Cheap structural check that a downloaded body is actually one of these
/// lists and not, say, a captive-portal login page — same reasoning as
/// `adblock::filter_lists::looks_like_filter_list`.
fn looks_like_threat_list(body: &str) -> bool {
    count_host_lines(body) >= 20
}

/// Below this, a shrink is just as likely to be the lists genuinely being
/// small (a fresh install, a slow first refresh) as it is to be a truncated
/// fetch — `is_an_implausible_shrink` only judges refreshes starting from a
/// list that was already substantial.
const SHRINK_CHECK_BASELINE: usize = 500;

/// Whether `new` looks like a truncated/tampered fetch rather than a
/// genuine update, given what was cached before it.
///
/// `looks_like_threat_list`'s 20-line floor catches an empty or
/// wildly-wrong response (a captive portal page) but not a *partial* one: a
/// mirror that used to serve tens of thousands of entries and gets cut off
/// by a network blip, a captive portal that still returns 200 with a
/// half-written body, or a compromised source serving a curated
/// just-past-the-floor list all produce something that individually passes
/// every other check. Losing more than half of a previously-substantial list
/// in one refresh reads as a failed fetch, not a real shrink — phishing/abuse
/// lists don't halve overnight — so it's treated as one and the stale (but
/// genuine) cache is kept instead.
fn is_an_implausible_shrink(previous_hosts: usize, new_hosts: usize) -> bool {
    previous_hosts >= SHRINK_CHECK_BASELINE && new_hosts * 2 < previous_hosts
}

/// How old the cached threat list may get before it's re-downloaded.
///
/// Shorter than `adblock::filter_lists::CACHE_TTL` because the value of this
/// data is almost entirely in its freshness: a phishing domain's useful life
/// is measured in days, and URLhaus/OpenPhish publish continuously. The
/// cache previously never expired at all, so an install that fetched the
/// list once kept "protecting" against a snapshot that aged out completely
/// — arguably worse than the feature being off, since the UI still claims
/// the check is running.
pub const CACHE_TTL: Duration = Duration::from_secs(6 * 60 * 60);

fn cache_age(path: &Path) -> Option<Duration> {
    let modified = std::fs::metadata(path).ok()?.modified().ok()?;
    std::time::SystemTime::now().duration_since(modified).ok()
}

fn read_cache(cache_file: &Path) -> Option<String> {
    let cached = std::fs::read_to_string(cache_file).ok()?;
    (!cached.trim().is_empty()).then_some(cached)
}

async fn download_into_cache(cache_file: &Path, previous: Option<&str>) -> Option<String> {
    let combined = download_lists().await;
    if combined.trim().is_empty() {
        return None;
    }
    if let Some(previous) = previous {
        let previous_hosts = count_host_lines(previous);
        let new_hosts = count_host_lines(&combined);
        if is_an_implausible_shrink(previous_hosts, new_hosts) {
            log::warn!(
                "threat list refresh shrank from {previous_hosts} to {new_hosts} entries; keeping the cached copy instead"
            );
            return None;
        }
    }
    let _ = crate::atomic_file::write_atomic(cache_file, combined.as_bytes());
    Some(combined)
}

/// Loads the combined threat-list text for startup (or for the moment the
/// setting is switched on): the cache while it's within `CACHE_TTL`,
/// otherwise a fresh download, falling back to the stale cache if that
/// fails. Same shape as `adblock::filter_lists::load_filter_rules`.
pub async fn load_threat_list(cache_dir: &Path) -> String {
    let _ = std::fs::create_dir_all(cache_dir);
    let cache_file = cache_dir.join("threats.txt");

    let cached = read_cache(&cache_file);
    if cached.is_some() && cache_age(&cache_file).is_some_and(|age| age < CACHE_TTL) {
        return cached.unwrap_or_default();
    }

    if let Some(downloaded) = download_into_cache(&cache_file, cached.as_deref()).await {
        return downloaded;
    }
    match cached {
        Some(stale) => {
            log::warn!("threat list refresh failed; continuing with the cached copy");
            stale
        }
        None => {
            log::warn!(
                "failed to download threat-intel lists; phishing protection has no data yet"
            );
            String::new()
        }
    }
}

/// Periodic-refresh counterpart to `load_threat_list` — `Some` only when a
/// download actually landed. See `adblock::filter_lists::refresh_filter_rules`.
pub async fn refresh_threat_list(cache_dir: &Path) -> Option<String> {
    let cache_file = cache_dir.join("threats.txt");
    if cache_age(&cache_file).is_some_and(|age| age < CACHE_TTL) {
        return None;
    }
    let previous = read_cache(&cache_file);
    download_into_cache(&cache_file, previous.as_deref()).await
}

async fn download_lists() -> String {
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        // `fetch_one` already refuses a non-`https://` URL, but that only
        // checks the URL this request *starts* at — the default client
        // follows redirects with no scheme restriction of its own, so a
        // 3xx response pointing at `http://` would otherwise be followed
        // and fetch the actual list body in the clear. `https_only` is
        // enforced for the whole redirect chain, not just the first hop.
        .https_only(true)
        .build()
    {
        Ok(c) => c,
        Err(_) => return String::new(),
    };

    let mut tasks = tokio::task::JoinSet::new();
    for url in LIST_URLS {
        let client = client.clone();
        let url = url.to_string();
        tasks.spawn(async move { fetch_one(&client, &url).await });
    }

    let mut parts = Vec::with_capacity(LIST_URLS.len());
    while let Some(joined) = tasks.join_next().await {
        if let Ok(Some(text)) = joined {
            parts.push(text);
        }
    }
    parts.join("\n")
}

/// Reads a response body up to `max` bytes, checking `Content-Length` first
/// as a cheap rejection and enforcing the cap chunk-by-chunk for a server
/// that lies about (or omits) that header — same helper shape as
/// `site_app.rs`'s `capped_bytes`, kept local here since threat lists are
/// text rather than binary.
async fn capped_text(mut response: reqwest::Response, max: usize) -> Option<String> {
    if response
        .content_length()
        .is_some_and(|len| len as usize > max)
    {
        return None;
    }
    let mut buf = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                if buf.len() + chunk.len() > max {
                    return None;
                }
                buf.extend_from_slice(&chunk);
            }
            Ok(None) => return String::from_utf8(buf).ok(),
            Err(_) => return None,
        }
    }
}

async fn fetch_one(client: &reqwest::Client, url: &str) -> Option<String> {
    if !url.starts_with("https://") {
        log::error!("refusing to fetch threat list over a non-HTTPS URL: {url}");
        return None;
    }

    let response = match client.get(url).send().await {
        Ok(resp) => resp,
        Err(err) => {
            log::warn!("failed to fetch threat list {url}: {err}");
            return None;
        }
    };
    if !response.status().is_success() {
        log::warn!("threat list {url} returned HTTP {}", response.status());
        return None;
    }
    // Capped chunk-by-chunk, not read whole and checked after: `.text()`
    // buffers the entire body first, so a server with a valid TLS cert but a
    // missing/lying `Content-Length` (a compromised or mirrored upstream —
    // this doesn't require breaking HTTPS at all) could otherwise be made to
    // grow this response without bound before the size check ever runs.
    let Some(body) = capped_text(response, MAX_LIST_BYTES).await else {
        log::warn!("threat list {url} was too large, or not valid UTF-8; ignoring it");
        return None;
    };
    if !looks_like_threat_list(&body) {
        log::warn!("threat list {url} did not look like a threat list; ignoring it");
        return None;
    }
    Some(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_hosts_file_lines() {
        let list = ThreatList::empty();
        list.replace_domains("0.0.0.0 evil.example\n0.0.0.0 also-evil.example\n# comment\n");
        assert!(list.is_listed("evil.example"));
        assert!(list.is_listed("also-evil.example"));
        assert!(!list.is_listed("fine.example"));
    }

    /// The feeds list registrable domains; the URLs users actually land on
    /// are usually a subdomain of one.
    #[test]
    fn subdomains_of_a_listed_domain_are_listed_too() {
        let list = ThreatList::empty();
        list.replace_domains("0.0.0.0 bad.example\n");
        assert!(list.is_listed("bad.example"));
        assert!(list.is_listed("www.bad.example"));
        assert!(list.is_listed("login.secure.bad.example"));
        assert!(list.is_listed("WWW.BAD.EXAMPLE"));
        assert!(list.is_listed("bad.example."));
    }

    /// Walking up labels must not turn into "anything sharing a suffix".
    #[test]
    fn unrelated_and_parent_domains_stay_unlisted() {
        let list = ThreatList::empty();
        list.replace_domains("0.0.0.0 bad.example\n");
        assert!(!list.is_listed("example"));
        assert!(!list.is_listed("notbad.example"));
        assert!(!list.is_listed("bad.example.evil.test"));

        let list = ThreatList::empty();
        list.replace_domains("0.0.0.0 evil.host.example\n");
        assert!(!list.is_listed("host.example"));
        assert!(list.is_listed("a.evil.host.example"));
    }

    /// URLhaus's hosts file separates address and host with a tab
    /// (`127.0.0.1	123.example`), not the space a hand-written hosts file
    /// uses. Matching only the space dropped every entry in it — and with
    /// no host lines parsed, the whole feed failed the plausibility check
    /// and was discarded, leaving malware protection with nothing.
    #[test]
    fn parses_tab_separated_hosts_lines() {
        let list = ThreatList::empty();
        list.replace_domains(
            "127.0.0.1	123.ywxww.net
0.0.0.0	bad.example
127.0.0.1   spaced.example
",
        );
        assert!(list.is_listed("123.ywxww.net"));
        assert!(list.is_listed("bad.example"));
        assert!(list.is_listed("spaced.example"));
        let feed: String = (0..25)
            .map(|i| {
                format!(
                    "127.0.0.1	bad{i}.example
"
                )
            })
            .collect();
        assert!(looks_like_threat_list(&feed));
    }

    #[test]
    fn parses_bare_url_lines() {
        let list = ThreatList::empty();
        list.replace_domains("https://phish.example/login\nhttp://another.example/steal?x=1\n");
        assert!(list.is_listed("phish.example"));
        assert!(list.is_listed("another.example"));
    }

    #[test]
    fn ignores_comments_and_blank_lines() {
        let list = ThreatList::empty();
        list.replace_domains("\n# nothing here\n   \n! also nothing\n");
        assert_eq!(list.len(), 0);
    }

    #[test]
    fn rejects_a_tiny_body_as_not_a_real_list() {
        assert!(!looks_like_threat_list("0.0.0.0 one.example\n"));
    }

    #[test]
    fn accepts_a_plausible_sized_list() {
        let body: String = (0..25)
            .map(|i| format!("0.0.0.0 bad{i}.example\n"))
            .collect();
        assert!(looks_like_threat_list(&body));
    }

    #[test]
    fn every_configured_list_url_is_https() {
        for url in LIST_URLS {
            assert!(url.starts_with("https://"), "{url} is not HTTPS");
        }
    }

    #[test]
    fn a_refresh_that_loses_most_of_a_large_list_is_treated_as_a_bad_fetch() {
        assert!(is_an_implausible_shrink(20_000, 25));
        assert!(is_an_implausible_shrink(20_000, 9_999));
    }

    #[test]
    fn an_ordinary_fluctuation_is_not_flagged() {
        assert!(!is_an_implausible_shrink(20_000, 15_000));
        assert!(!is_an_implausible_shrink(20_000, 20_500));
    }

    #[test]
    fn a_small_starting_list_is_never_flagged() {
        // Below `SHRINK_CHECK_BASELINE` — a fresh install or a slow first
        // refresh legitimately starts small, and calling that "implausible"
        // would refuse to ever build up a cache in the first place.
        assert!(!is_an_implausible_shrink(100, 0));
    }
}
