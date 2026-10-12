//! Which URL schemes a tab is allowed to be pointed at.
//!
//! Navigation targets do not all come from the address bar. They also come
//! from a bookmarks file the user imported (`bookmarks::netscape::parse`
//! takes whatever is in each `HREF` with no filtering), from a restored
//! workspace or session, and from a page's own "open in new tab" request.
//! Any of those can carry a scheme that is not a web page:
//!
//! * `javascript:` executes in whatever document it lands in, so a crafted
//!   bookmarks file becomes stored script execution the moment the user
//!   clicks the imported entry;
//! * `file:` reads the local disk, turning an imported bookmark into a way
//!   to surface local files;
//! * `data:` renders attacker-authored markup that then appears to come
//!   from the browser itself.
//!
//! Real browsers refuse to navigate to `javascript:` from a bookmark click
//! or the address bar for exactly this reason. This is the one place that
//! decision is made, so every entry point agrees.

/// Schemes a tab may be navigated to.
///
/// `http`/`https` are the web. `about` is needed for `about:blank`.
/// `browser` is this app's own internal-page sentinel (see
/// `commands::tabs::NEW_TAB_URL` and friends), which never reaches a real
/// navigation — `attach_tab_webview` maps it to a bundled asset first.
const ALLOWED_SCHEMES: &[&str] = &["http", "https", "about", "browser"];

/// True if `url` is something a tab may be pointed at.
///
/// Unparseable input is rejected rather than passed through: callers that
/// accept free-form text (the address bar) resolve it to a real URL or a
/// search query *before* getting here.
pub fn is_navigable(url: &str) -> bool {
    match tauri::Url::parse(url) {
        Ok(parsed) => ALLOWED_SCHEMES.contains(&parsed.scheme()) || is_dropped_file(&parsed),
        Err(_) => false,
    }
}

/// Local files the person dragged into the browser this run (see
/// `chrome_drop`). `file:` stays refused everywhere else: these exact
/// addresses are the only ones a tab may open, because the person put them
/// there by hand.
static DROPPED_FILES: std::sync::LazyLock<parking_lot::Mutex<std::collections::HashSet<String>>> =
    std::sync::LazyLock::new(Default::default);

pub fn permit_dropped_file(url: &str) {
    if let Ok(parsed) = tauri::Url::parse(url) {
        if parsed.scheme() == "file" {
            DROPPED_FILES.lock().insert(parsed.to_string());
        }
    }
}

/// True if `url` is a file the person dropped into the browser.
pub fn is_dropped_file(url: &tauri::Url) -> bool {
    url.scheme() == "file" && DROPPED_FILES.lock().contains(url.as_str())
}

/// True if `url` is something *another program* may ask this browser to
/// open.
///
/// Deliberately narrower than `is_navigable`. That list includes `browser`,
/// this app's own internal-page sentinel, which is correct for the address
/// bar and for restoring a session — but once this browser is the registered
/// default, `launch::parse` reads the same arguments Windows hands it from
/// whatever clicked a link. `browser://settings` is not a page anything
/// outside the browser has any business naming, and `about:` is not a page
/// at all. The web is what an external caller gets to ask for.
pub fn is_navigable_from_outside(url: &str) -> bool {
    // `is_web_content`, not just the scheme: `http://tauri.localhost/...` is
    // this browser's own origin, and `--app=` builds its window straight from
    // the address, bypassing the tab navigation filter that refuses it.
    is_web_content(url)
}

/// `Ok(())` if `url` may be navigated to, otherwise a message suitable for
/// surfacing to the frontend.
pub fn ensure_navigable(url: &str) -> Result<(), String> {
    if is_navigable(url) {
        Ok(())
    } else {
        Err(format!("refusing to navigate to unsupported URL: {url}"))
    }
}

/// Hosts this app's own bundled pages are served from. On Windows a
/// `WebviewUrl::App` page loads over `http://tauri.localhost/...`, which is
/// indistinguishable from real web content by scheme alone — hence a host
/// check rather than a scheme check.
const APP_HOSTS: &[&str] = &["tauri.localhost", "ipc.localhost"];

/// True if `host` is one this browser serves its *own* pages from.
///
/// The distinction this draws is the one the whole IPC model rests on. A
/// document on one of these hosts is `Origin::Local` to Tauri, and this build
/// registers no ACL manifest for its own commands (only the `page-bridge`
/// plugin has one), so the check in `tauri::webview::on_message` reduces to
/// "is it local?" — a local document reaches every `#[tauri::command]` in the
/// app, with no permission required. A document on any other host reaches
/// only what `capabilities/page-bridge.json` grants.
///
/// So this is not a cosmetic distinction between "our pages" and "their
/// pages", it is the privilege boundary, and anything that decides where a
/// tab may be *pointed* has to consult it. See `commands::tabs`'s
/// `on_navigation`: without this check the filter was scheme-only, so a
/// hostile page could navigate the tab it was running in to
/// `http://tauri.localhost/...` and land a document on the privileged origin.
///
/// In a debug build the Vite dev server is the app origin too — Tauri's own
/// `is_local_url` treats `devUrl` as local — so it has to be covered here or
/// the check would pass in development and fail in release.
pub fn is_app_host(host: &str) -> bool {
    // A trailing dot is the same name to DNS (`tauri.localhost.`).
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    if APP_HOSTS.contains(&host.as_str()) {
        return true;
    }
    #[cfg(debug_assertions)]
    {
        if matches!(host.as_str(), "localhost" | "127.0.0.1" | "[::1]") {
            return true;
        }
    }
    false
}

/// True if `url` is genuine remote web content, as opposed to one of this
/// browser's own pages (New Tab, History, Settings, the plugin host…).
///
/// The distinction matters wherever page-scoped, plugin-supplied code gets
/// near a document: a tab showing an internal page is on the app's *own*
/// origin, where `window.__TAURI__` reaches the entire app command surface
/// (see `capabilities/plugin-tab.json` — those commands have no ACL to
/// restrict, only origin). A content script injected there would run with
/// full browser privileges rather than page privileges, so plugin injection
/// and the plugin message bridge both refuse anything that isn't web
/// content. `plugins::manifest::url_matches_pattern` also refuses to let a
/// `*` scheme match a non-web scheme; this is the second, host-level half of
/// the same rule.
pub fn is_web_content(url: &str) -> bool {
    match tauri::Url::parse(url) {
        Ok(parsed) => {
            matches!(parsed.scheme(), "http" | "https")
                && parsed
                    .host_str()
                    .is_some_and(|host| {
                        // Trailing dot: `tauri.localhost.` is the same name.
                        !APP_HOSTS.contains(&host.trim_end_matches('.').to_ascii_lowercase().as_str())
                    })
        }
        Err(_) => false,
    }
}

/// Whether `host` is covered by a user-written list of hostnames — the four
/// "one hostname per line" fields in settings, and every other place that
/// asks "did the person name this site?".
///
/// Matching is what someone typing `example.com` into such a field means by
/// it: the host itself, the same host with or without `www.`, and any
/// subdomain — but only on a label boundary, so `notexample.com` is a
/// different site. Both sides go through `normalize_host`, so an entry
/// pasted as a whole URL (which is what is on the clipboard when someone
/// decides to write a rule) works too.
///
/// One rule for every list, because they are presented to the user as one
/// kind of thing and were not behaving as one: three of the four compared
/// with plain string equality, so an exemption written as `example.com`
/// silently failed to cover `www.example.com` — history the person asked to
/// keep was swept anyway, and the HTTPS-only and referrer exemptions did
/// nothing on the `www` form of the site they named.
pub fn host_matches_list(list: &[String], host: &str) -> bool {
    if list.is_empty() {
        return false;
    }
    let host = normalize_host(host);
    if host.is_empty() {
        return false;
    }
    list.iter().any(|entry| {
        let entry = normalize_host(entry);
        !entry.is_empty() && (host == entry || host.ends_with(&format!(".{entry}")))
    })
}

/// Hosts that serve "are you human" challenges. Their images and tokens are
/// fetched cross-origin with the page's cookie and Referer, and a challenge
/// that arrives without them comes back blank (the picture grid in IMDb's
/// AWS WAF check was empty), so the third-party cookie and referrer
/// protections leave them alone.
const HUMAN_CHECK_HOSTS: &[&str] = &[
    "awswaf.com",
    "hcaptcha.com",
    "recaptcha.net",
    "challenges.cloudflare.com",
    "arkoselabs.com",
    "funcaptcha.com",
    "geetest.com",
    "captcha-delivery.com",
    "perimeterx.net",
    "px-cloud.net",
    "px-cdn.net",
];

pub fn is_human_check_host(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    HUMAN_CHECK_HOSTS
        .iter()
        .any(|entry| host == *entry || host.ends_with(&format!(".{entry}")))
}

/// Same registrable domain: `www.imdb.com` and `images.imdb.com` are one
/// party, not third parties to each other.
pub fn same_site_hosts(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    match (psl::domain_str(a), psl::domain_str(b)) {
        (Some(da), Some(db)) => da == db,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn human_check_hosts_and_same_site() {
        assert!(is_human_check_host("abc.eu-west-1.captcha.awswaf.com"));
        assert!(!is_human_check_host("notawswaf.com"));
        assert!(same_site_hosts("www.imdb.com", "images.imdb.com"));
        assert!(!same_site_hosts("www.imdb.com", "example.com"));
    }

    #[test]
    fn app_pages_are_not_web_content() {
        assert!(!is_web_content("http://tauri.localhost/newtab.html"));
        assert!(!is_web_content("https://TAURI.localhost/plugins.html"));
        assert!(!is_web_content("tauri://localhost/index.html"));
        assert!(!is_web_content("browser://newtab"));
        assert!(!is_web_content("about:blank"));
        assert!(!is_web_content("file:///C:/x"));
    }

    #[test]
    fn another_program_cannot_name_the_browsers_own_origin() {
        for url in [
            "http://tauri.localhost/settings.html",
            "https://tauri.localhost./settings.html",
            "http://ipc.localhost/",
        ] {
            assert!(!is_navigable_from_outside(url), "{url} was accepted");
        }
        assert!(is_navigable_from_outside("https://example.com/"));
    }

    #[test]
    fn real_sites_are_web_content() {
        assert!(is_web_content("https://example.com/a"));
        assert!(is_web_content("http://localhost:3000/app"));
    }

    #[test]
    fn allows_ordinary_web_pages() {
        assert!(is_navigable("https://example.com"));
        assert!(is_navigable("http://example.com/a?b=1#c"));
        assert!(is_navigable("https://user:pw@example.com:8443/x"));
    }

    #[test]
    fn allows_about_blank_and_internal_pages() {
        assert!(is_navigable("about:blank"));
        assert!(is_navigable("browser://newtab"));
        assert!(is_navigable("browser://history"));
    }

    /// The bookmark-import attack the allow-list exists for.
    #[test]
    fn rejects_javascript_urls() {
        assert!(!is_navigable("javascript:alert(1)"));
        assert!(!is_navigable("JavaScript:alert(1)"));
        assert!(!is_navigable("jAvAsCrIpT:fetch('//evil')"));
    }

    #[test]
    fn rejects_local_file_and_inline_document_schemes() {
        assert!(!is_navigable("file:///C:/Windows/win.ini"));
        assert!(!is_navigable("file://///server/share/x"));
        assert!(!is_navigable("data:text/html,<script>alert(1)</script>"));
        assert!(!is_navigable("blob:https://example.com/abc"));
    }

    #[test]
    fn rejects_other_local_handlers() {
        assert!(!is_navigable("vbscript:msgbox(1)"));
        assert!(!is_navigable("ms-msdt:/id"));
        assert!(!is_navigable("search-ms:query=x"));
    }

    #[test]
    fn rejects_unparseable_or_empty_input() {
        assert!(!is_navigable(""));
        assert!(!is_navigable("   "));
        assert!(!is_navigable("not a url at all"));
        assert!(!is_navigable("example.com"));
    }

    /// Scheme comparison must be case-insensitive, which `Url::parse`
    /// normalises for us — pinned so a future hand-rolled parser can't
    /// quietly reintroduce a bypass.
    #[test]
    fn scheme_matching_is_case_insensitive() {
        assert!(is_navigable("HTTPS://example.com"));
        assert!(is_navigable("HtTp://example.com"));
    }

    #[test]
    fn ensure_navigable_reports_the_offending_url() {
        let err = ensure_navigable("javascript:alert(1)").unwrap_err();
        assert!(err.contains("javascript:alert(1)"), "message was: {err}");
        assert!(ensure_navigable("https://example.com").is_ok());
    }
}

/// The form a host is stored and compared in: lowercase, no leading `www.`,
/// no scheme, no path.
///
/// Stripping `www.` at both ends of the comparison is what makes a rule
/// written for `example.com` apply on `www.example.com`, which is the same
/// site and is what anybody typing the former means.
pub fn normalize_host(input: &str) -> String {
    let trimmed = input.trim().to_lowercase();
    let without_scheme = trimmed
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or(&trimmed);
    let host = without_scheme
        .split(['/', '?', '#'])
        .next()
        .unwrap_or(without_scheme);
    let host = host.split('@').next_back().unwrap_or(host);
    let host = match host.rsplit_once(':') {
        Some((left, right)) if right.chars().all(|c| c.is_ascii_digit()) => left,
        _ => host,
    };
    host.trim_start_matches("www.")
        .trim_matches('.')
        .to_string()
}

#[cfg(test)]
mod host_tests {
    use super::normalize_host;

    #[test]
    fn a_pasted_url_is_reduced_to_its_host() {
        assert_eq!(
            normalize_host("https://www.example.com/a/b?c=1#d"),
            "example.com"
        );
    }

    #[test]
    fn a_port_is_dropped_but_an_ipv6_literal_is_not_mangled() {
        assert_eq!(normalize_host("localhost:3000"), "localhost");
        assert_eq!(normalize_host("[::1]"), "[::1]");
    }

    #[test]
    fn the_www_form_and_the_bare_form_normalise_together() {
        assert_eq!(
            normalize_host("Example.COM"),
            normalize_host("WWW.example.com")
        );
    }

    #[test]
    fn a_list_entry_covers_the_www_form_and_subdomains() {
        let list = vec!["example.com".to_string()];
        assert!(super::host_matches_list(&list, "example.com"));
        assert!(super::host_matches_list(&list, "www.example.com"));
        assert!(super::host_matches_list(&list, "mail.example.com"));
        let www = vec!["www.example.com".to_string()];
        assert!(super::host_matches_list(&www, "example.com"));
    }

    /// The whole point of matching on a label boundary: an exemption for one
    /// site must not quietly extend to a different one that ends the same.
    #[test]
    fn a_list_entry_does_not_leak_onto_a_lookalike() {
        let list = vec!["example.com".to_string()];
        assert!(!super::host_matches_list(&list, "notexample.com"));
        assert!(!super::host_matches_list(&list, "example.com.evil.test"));
    }

    /// What someone actually has on the clipboard when they go to write one
    /// of these rules.
    #[test]
    fn a_pasted_url_works_as_a_list_entry() {
        let list = vec!["https://www.example.com/some/page".to_string()];
        assert!(super::host_matches_list(&list, "example.com"));
    }

    #[test]
    fn an_empty_list_matches_nothing() {
        assert!(!super::host_matches_list(&[], "example.com"));
    }

    #[test]
    fn nothing_normalises_to_nothing() {
        assert_eq!(normalize_host("   "), "");
    }
}

#[cfg(test)]
mod app_host_tests {
    use super::*;

    /// The privilege boundary this whole module exists to draw. A document
    /// on one of these hosts reaches every command in the app; a document
    /// anywhere else reaches only the `page-bridge` grant.
    #[test]
    fn the_app_s_own_hosts_are_recognised() {
        assert!(is_app_host("tauri.localhost"));
        assert!(is_app_host("ipc.localhost"));
        assert!(is_app_host("TAURI.localhost"));
        assert!(is_app_host("Tauri.LocalHost"));
    }

    /// The lookalikes an attacker would reach for first: a suffix match, a
    /// prefix match, and a subdomain of the real thing.
    #[test]
    fn lookalike_hosts_are_not_the_app() {
        for host in [
            "tauri.localhost.evil.test",
            "eviltauri.localhost",
            "not-tauri.localhost",
            "tauri-localhost",
            "example.com",
        ] {
            assert!(!is_app_host(host), "{host} was treated as the app's origin");
        }
    }

    /// `commands::tabs`'s `on_navigation` is built on this: the app origin
    /// is reachable by construction, never by navigating to it.
    #[test]
    fn a_hostile_page_cannot_name_the_app_origin() {
        let target = tauri::Url::parse("http://tauri.localhost/settings.html").unwrap();
        assert!(is_app_host(target.host_str().unwrap()));
        let ordinary = tauri::Url::parse("https://example.com/settings.html").unwrap();
        assert!(!is_app_host(ordinary.host_str().unwrap()));
    }
}

/// The release build aborts on any panic, so a parser that panics on odd input
/// does not fail one request, it closes the browser. These feed the address
/// and host parsers a lot of hostile text and only ask that they come back.
#[cfg(test)]
mod hostile_input_tests {
    use super::*;
    use crate::plugins::page::{is_own_host, parse_path};

    struct Xorshift(u64);
    impl Xorshift {
        fn next(&mut self) -> u64 {
            let mut x = self.0;
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            self.0 = x;
            x
        }
    }

    const PIECES: &[&str] = &[
        "http://", "https://", "file:///", "javascript:", "data:", "browser://", "about:", "blob:", "[", "]",
        "::1", "%", "%2e%2e", "%00", "%zz", "..", "/", "\\", "@", ":", "?", "#", " ", "\t", "\n", "\0", "é", "я",
        "😀", "\u{202e}", "\u{feff}", "xn--", "xn--a", "localhost", "example.com", "a", "0", "999999999999", ".",
        "-", "_", "{", "}", "<", ">", "\"", "'", "192.168.0.1", "0x7f.1", "[::ffff:1.2.3.4]",
    ];

    fn sample(rng: &mut Xorshift) -> String {
        let pieces = rng.next() % 14;
        (0..pieces)
            .map(|_| PIECES[(rng.next() as usize) % PIECES.len()])
            .collect()
    }

    fn feed(input: &str) {
        let _ = is_navigable(input);
        let _ = is_navigable_from_outside(input);
        let _ = is_web_content(input);
        let _ = is_app_host(input);
        let _ = is_human_check_host(input);
        let _ = normalize_host(input);
        let _ = is_own_host(input);
        let _ = parse_path(input);
        if let Ok(url) = tauri::Url::parse(input) {
            let _ = is_dropped_file(&url);
        }
    }

    #[test]
    fn parsers_survive_hostile_input() {
        let mut rng = Xorshift(0x9E37_79B9_7F4A_7C15);
        for _ in 0..30_000 {
            feed(&sample(&mut rng));
        }
    }

    #[test]
    fn parsers_survive_very_long_input() {
        for input in [
            "a".repeat(1_000_000),
            "[".repeat(100_000),
            "http://".repeat(50_000),
            "%".repeat(300_000),
            format!("https://{}.com/", "a.".repeat(100_000)),
        ] {
            feed(&input);
        }
    }
}

#[cfg(test)]
mod outside_tests {
    use super::*;

    /// What another program on the machine may ask this browser to open once
    /// it is the registered default.
    #[test]
    fn only_the_web_comes_in_from_outside() {
        assert!(is_navigable_from_outside("https://example.com/a"));
        assert!(is_navigable_from_outside("http://example.com"));
    }

    /// Navigable from the address bar, but not something an external caller
    /// gets to name — the sentinel is this browser's own private namespace.
    #[test]
    fn internal_and_local_schemes_stay_internal() {
        for url in [
            "browser://settings",
            "browser://hidden",
            "browser://newtab",
            "about:blank",
            "file:///C:/Windows/win.ini",
            "javascript:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "",
            "not a url",
        ] {
            assert!(
                !is_navigable_from_outside(url),
                "{url} was accepted from outside"
            );
        }
    }

    /// The narrower predicate must stay a strict subset of the broader one,
    /// or an external caller could reach something the address bar cannot.
    #[test]
    fn outside_is_a_subset_of_navigable() {
        for url in [
            "https://example.com",
            "http://example.com",
            "browser://newtab",
            "about:blank",
            "javascript:alert(1)",
        ] {
            if is_navigable_from_outside(url) {
                assert!(is_navigable(url), "{url} is reachable only from outside");
            }
        }
    }
}
