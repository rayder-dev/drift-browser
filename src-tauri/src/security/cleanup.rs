use std::collections::HashSet;
use std::sync::atomic::Ordering;

use tauri::{AppHandle, Manager};
use webview2_com::take_pwstr;
use webview2_com::ClearBrowsingDataCompletedHandler;
use webview2_com::GetCookiesCompletedHandler;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, ICoreWebView2CookieManager, ICoreWebView2Profile2, ICoreWebView2_13,
    ICoreWebView2_2, COREWEBVIEW2_BROWSING_DATA_KINDS_CACHE_STORAGE,
    COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE,
};
use windows::core::{Interface, HSTRING, PCWSTR, PWSTR};

use crate::history::storage::HistoryState;
use crate::settings::storage::SettingsState;
use crate::state::browser_state::BrowserState;

/// Every cookie domain worth deleting for the set of visited `hosts`.
///
/// A site almost never sets its cookies on the exact host you browsed:
/// visiting `www.example.com` typically leaves a session cookie scoped to
/// `example.com` (sent as `Domain=.example.com`), which a deletion keyed on
/// `www.example.com` alone does not match — so the sweep left behind exactly
/// the cookies that identify the user. Each visited host therefore
/// contributes itself *and* each of its parent domains, stopping while at
/// least two labels remain so a bare TLD is never produced.
///
/// The whitelist is applied per candidate, not per visited host, so
/// whitelisting a subdomain doesn't accidentally protect the parent's
/// cookies for every other subdomain. Each candidate is tested with
/// `url_policy::host_matches_list`, the rule every hostname list in settings
/// uses: "keep data for example.com" therefore also keeps
/// `www.example.com`'s cookies, which is what the person writing that line
/// means by it — exact membership left the cookies of the `www` form of a
/// whitelisted site being deleted.
fn cookie_domains_to_clear(hosts: &HashSet<String>, whitelist: &[String]) -> Vec<String> {
    let mut domains: HashSet<String> = HashSet::new();
    for host in hosts {
        let mut candidate = host.as_str();
        loop {
            if !crate::url_policy::host_matches_list(whitelist, candidate) {
                domains.insert(candidate.to_string());
            }
            match candidate.split_once('.') {
                Some((_, rest)) if rest.contains('.') => candidate = rest,
                _ => break,
            }
        }
    }
    let mut domains: Vec<String> = domains.into_iter().collect();
    domains.sort();
    domains
}

/// Removes every cookie in the profile except those whose domain the
/// whitelist names. With no whitelist that is all of them; otherwise the list
/// of cookies is read first (an empty address asks for the whole profile's)
/// and the ones outside the whitelist are deleted one by one.
fn sweep_remaining_cookies(manager: &ICoreWebView2CookieManager, whitelist: Vec<String>) {
    if whitelist.is_empty() {
        let _ = unsafe { manager.DeleteAllCookies() };
        return;
    }
    let deleter = manager.clone();
    let handler = GetCookiesCompletedHandler::create(Box::new(move |result, list| {
        if result.is_err() {
            return Ok(());
        }
        let Some(list) = list else {
            return Ok(());
        };
        let mut count = 0u32;
        let _ = unsafe { list.Count(&mut count) };
        for i in 0..count {
            let Ok(cookie) = (unsafe { list.GetValueAtIndex(i) }) else {
                continue;
            };
            let mut raw = PWSTR::null();
            if unsafe { cookie.Domain(&mut raw) }.is_err() {
                continue;
            }
            let domain = take_pwstr(raw);
            if !crate::url_policy::host_matches_list(&whitelist, domain.trim_start_matches('.')) {
                let _ = unsafe { deleter.DeleteCookie(&cookie) };
            }
        }
        Ok(())
    }));
    let everything: Vec<u16> = vec![0];
    let _ = unsafe { manager.GetCookies(PCWSTR(everything.as_ptr()), &handler) };
}

/// Runs the "clear on exit" sweep (`Settings::clear_data_on_exit`) once per
/// process launch, tied to the very first tab's webview becoming available
/// — not to shutdown. Chrome's own "clear cookies/history on close" ships
/// the same way, for the same reason: shutdown is not a safe place to await
/// an async COM round trip (cookie deletion, `ClearBrowsingData`) — the
/// process can exit out from under it and silently skip the clear. Running
/// it here instead means the *previous* session's data is what gets
/// cleared, right before the user starts using this one; from the user's
/// perspective (the data is gone by the time they're back in the browser)
/// it reads the same as "cleared on close" would have.
pub fn run_startup_cleanup_if_needed(webview2: &ICoreWebView2, app: &AppHandle) {
    let browser_state = app.state::<BrowserState>();
    if browser_state
        .startup_cleanup_done
        .swap(true, Ordering::SeqCst)
    {
        return;
    }

    let (enabled, whitelist) = {
        let settings_state = app.state::<SettingsState>();
        let settings = settings_state.settings.lock();
        (
            settings.clear_data_on_exit,
            settings.clear_data_whitelist.clone(),
        )
    };
    if !enabled {
        return;
    }

    let history = app.state::<HistoryState>();
    let hosts: HashSet<String> = history
        .entries
        .lock()
        .iter()
        .filter_map(|e| {
            tauri::Url::parse(&e.url)
                .ok()
                .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
        })
        .collect();

    if let Ok(webview2_2) = webview2.cast::<ICoreWebView2_2>() {
        if let Ok(cookie_manager) = unsafe { webview2_2.CookieManager() } {
            for domain in cookie_domains_to_clear(&hosts, &whitelist) {
                let _ = unsafe {
                    cookie_manager.DeleteCookiesWithDomainAndPath(
                        &HSTRING::from(""),
                        &HSTRING::from(domain.as_str()),
                        &HSTRING::from(""),
                    )
                };
            }
            // And whatever the history does not know about: it keeps 5000
            // visits and is trimmed by its retention setting, so a site seen
            // long ago (or never recorded) kept its cookies through a sweep
            // that was switched on to remove them.
            sweep_remaining_cookies(&cookie_manager, whitelist.clone());
        }
    }

    history.clear_except_hosts(&whitelist);
    // And the text of every page that just left history: it would otherwise
    // stay searchable on the history page after the sweep that removed it.
    let kept: HashSet<String> = history.entries.lock().iter().map(|e| e.url.clone()).collect();
    app.state::<crate::page_index::storage::PageIndexState>()
        .retain_urls(&kept);

    if let Ok(webview2_13) = webview2.cast::<ICoreWebView2_13>() {
        if let Ok(profile) = unsafe { webview2_13.Profile() } {
            if let Ok(profile2) = profile.cast::<ICoreWebView2Profile2>() {
                let handler = ClearBrowsingDataCompletedHandler::create(Box::new(|_result| Ok(())));
                let _ = unsafe {
                    profile2.ClearBrowsingData(
                        COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE
                            | COREWEBVIEW2_BROWSING_DATA_KINDS_CACHE_STORAGE,
                        &handler,
                    )
                };
            }
        }
    }

    // The interface's own cache holds the icon of every site visited, which
    // is a list of them; it is not covered by the profile above.
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0);
    crate::commands::privacy::clear_chrome_cache(app, 0.0, now);

    log::info!(
        "clear-data-on-exit: swept cookies/history for {} host(s), {} whitelisted",
        hosts.len(),
        whitelist.len()
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    fn set(items: &[&str]) -> HashSet<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    fn list(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    /// The gap this exists for: a cookie set on the registrable domain while
    /// browsing `www.` survived a sweep keyed on the visited host alone.
    #[test]
    fn parent_domains_of_visited_hosts_are_included() {
        let domains = cookie_domains_to_clear(&set(&["www.example.com"]), &[]);
        assert_eq!(
            domains,
            vec!["example.com".to_string(), "www.example.com".to_string()]
        );
    }

    #[test]
    fn deep_subdomains_contribute_every_level_but_never_a_bare_tld() {
        let domains = cookie_domains_to_clear(&set(&["a.b.example.co.uk"]), &[]);
        assert!(domains.contains(&"a.b.example.co.uk".to_string()));
        assert!(domains.contains(&"example.co.uk".to_string()));
        assert!(domains.contains(&"co.uk".to_string()));
        assert!(!domains.contains(&"uk".to_string()), "produced a bare TLD");
    }

    /// "Keep data for example.com" means the site, not one exact spelling of
    /// its host: its own cookies, the `www` form's, and its subdomains' all
    /// stay. A site nobody named is untouched by that.
    #[test]
    fn a_whitelisted_site_keeps_its_cookies_at_every_level() {
        let domains = cookie_domains_to_clear(
            &set(&["www.example.com", "tracker.example.com", "shop.test"]),
            &list(&["example.com"]),
        );
        assert!(!domains.contains(&"example.com".to_string()));
        assert!(!domains.contains(&"www.example.com".to_string()));
        assert!(!domains.contains(&"tracker.example.com".to_string()));
        assert!(domains.contains(&"shop.test".to_string()));
    }

    #[test]
    fn overlapping_hosts_produce_each_domain_once() {
        let domains = cookie_domains_to_clear(&set(&["www.example.com", "mail.example.com"]), &[]);
        assert_eq!(domains.iter().filter(|d| *d == "example.com").count(), 1);
    }
}
