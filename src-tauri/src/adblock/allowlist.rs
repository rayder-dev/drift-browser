//! Per-site "allow ads on this site" matching.
//!
//! Lives here rather than inline at each call site because the allowlist has
//! to be consulted from three places that used to disagree: the network
//! filter (`webview_filter`), the cosmetic injection (`commands::tabs`), and
//! the in-page helper scripts. When only the first of those checked it, the
//! toggle disabled network blocking but left every element still hidden —
//! which reads to the user as "the switch does nothing", exactly when they
//! are trying to un-break a site.

/// Whether ad blocking is disabled for `host`.
///
/// Matches the host itself or any subdomain of an allowlisted entry, and
/// ignores a leading `www.` on either side, so allowlisting `example.com`
/// covers `www.example.com` and `cdn.example.com` — the behavior a user gets
/// from every other browser's site-settings toggle. Exact-string membership
/// (what this replaced) meant allowlisting a site from its `www.` URL left
/// the bare domain still blocked, and vice versa.
pub fn is_allowlisted(allowlist: &[String], host: &str) -> bool {
    crate::url_policy::host_matches_list(allowlist, host)
}

/// Whether the host of `url` is allowlisted. Returns `false` for anything
/// that isn't a URL with a host (`about:blank`, `data:`, app pages) — those
/// have no site to allowlist.
pub fn is_url_allowlisted(allowlist: &[String], url: &str) -> bool {
    tauri::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_string()))
        .is_some_and(|host| is_allowlisted(allowlist, &host))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list() -> Vec<String> {
        vec!["example.com".to_string(), "news.test".to_string()]
    }

    #[test]
    fn matches_the_exact_host() {
        assert!(is_allowlisted(&list(), "example.com"));
    }

    /// The bug this replaced: a user allowlisting from `www.example.com`
    /// found the bare domain still blocked, and vice versa.
    #[test]
    fn www_is_equivalent_in_both_directions() {
        assert!(is_allowlisted(&list(), "www.example.com"));
        assert!(is_allowlisted(
            &["www.example.com".to_string()],
            "example.com"
        ));
    }

    #[test]
    fn matches_subdomains() {
        assert!(is_allowlisted(&list(), "cdn.assets.example.com"));
    }

    /// Must not leak onto a domain that merely ends with the same text.
    #[test]
    fn does_not_match_a_suffix_lookalike() {
        assert!(!is_allowlisted(&list(), "notexample.com"));
        assert!(!is_allowlisted(&list(), "example.com.evil.test"));
    }

    #[test]
    fn is_case_and_trailing_dot_insensitive() {
        assert!(is_allowlisted(&list(), "EXAMPLE.COM."));
    }

    #[test]
    fn an_empty_list_allows_nothing() {
        assert!(!is_allowlisted(&[], "example.com"));
    }

    /// A blank entry must not become a wildcard that disables blocking
    /// everywhere.
    #[test]
    fn a_blank_entry_matches_nothing() {
        assert!(!is_allowlisted(
            &["".to_string(), "  ".to_string()],
            "example.com"
        ));
    }

    #[test]
    fn url_form_ignores_schemes_without_a_host() {
        assert!(is_url_allowlisted(
            &list(),
            "https://sub.example.com/path?q=1"
        ));
        assert!(!is_url_allowlisted(&list(), "about:blank"));
        assert!(!is_url_allowlisted(&list(), "data:text/html,hi"));
    }
}
