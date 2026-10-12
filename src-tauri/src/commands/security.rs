use std::sync::Arc;

use tauri::{AppHandle, Manager, Webview};

use crate::security::ThreatList;

/// Called by `security::warning_page::render`'s "Continue anyway" button.
///
/// The host to bypass is read from the *calling webview's own URL*, never
/// from an argument. The interstitial is served as the response body for the
/// flagged navigation itself (see `adblock::webview_filter`), so the
/// document's own URL is exactly the host being warned about — there is no
/// need to ask the page, and asking it was a real hole: the `page-bridge`
/// capability grants this command to every `http(s)` origin, so any site the
/// user happened to visit could call it with a *list* of other domains and
/// pre-emptively silence the interstitial for sites the user hadn't reached
/// yet. Bypasses last for the process lifetime (see `ThreatList::bypassed`),
/// which made that a durable, invisible downgrade of the protection.
/// Accepted only from a tab that is *actually showing* the interstitial for
/// the host it is calling about — see `BrowserState::threat_warnings`.
///
/// Reading the host from the caller's own URL is necessary but not
/// sufficient. The interstitial is the response body for the flagged
/// navigation, so it runs on the site's own origin, and the `page-bridge`
/// capability can therefore only grant this to every `http(s)` origin at
/// once. That left an ordinary page free to call it for itself at any time:
/// a bypass lasts for the process lifetime and the threat list refreshes
/// inside that, so a site could silence its own interstitial hours before
/// being listed and never be flagged at all. Matching against the record
/// makes the button work exactly where it is drawn, and nowhere else.
#[tauri::command]
pub fn bypass_threat_warning(app: AppHandle, webview: Webview) -> Result<(), String> {
    let url = webview.url().map_err(|e| e.to_string())?;
    let host = url
        .host_str()
        .ok_or_else(|| "no host to bypass".to_string())?
        .to_ascii_lowercase();

    let tab_id = crate::suspension::tab_id_from_label(&webview)?;
    let warned = app
        .state::<crate::state::browser_state::BrowserState>()
        .threat_warnings
        .lock()
        .get(&tab_id)
        .cloned();
    if warned.as_deref() != Some(host.as_str()) {
        return Err("no warning is showing for this site".to_string());
    }
    app.state::<crate::state::browser_state::BrowserState>()
        .threat_warnings
        .lock()
        .remove(&tab_id);

    app.state::<Arc<ThreatList>>().bypass(&host);
    Ok(())
}

/// "Open anyway" on `warning_page::render_filter_block`. Same rules as
/// `bypass_threat_warning` above: the host comes from the calling webview's
/// own URL, and only a tab actually showing that page for that host may
/// use it -- any page can reach this command, and one that could whitelist
/// itself unasked would make the filter's page blocking meaningless.
#[tauri::command]
pub fn bypass_filter_block(app: AppHandle, webview: Webview) -> Result<(), String> {
    let url = webview.url().map_err(|e| e.to_string())?;
    let host = url
        .host_str()
        .ok_or_else(|| "no host to open".to_string())?
        .to_ascii_lowercase();
    // A tab's id, or a site-app window's label (see `webview_filter`).
    let tab_id = crate::suspension::tab_id_from_label(&webview)
        .unwrap_or_else(|_| webview.label().to_string());
    let state = app.state::<crate::state::browser_state::BrowserState>();
    let shown = state.filter_block_pages.lock().get(&tab_id).cloned();
    if shown.as_deref() != Some(host.as_str()) {
        return Err("no blocked page is showing for this site".to_string());
    }
    state.filter_block_pages.lock().remove(&tab_id);
    state.filter_bypassed_hosts.lock().insert(host);
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::state::browser_state::BrowserState;

    /// The rule the command enforces, exercised against the state it reads:
    /// a tab may bypass only the host its own interstitial named, and only
    /// once. (The command itself needs a live `Webview` to ask which tab is
    /// calling, which no unit test can hand it — the decision it makes from
    /// that answer is here.)
    #[test]
    fn only_the_host_a_tab_was_warned_about_may_be_bypassed() {
        let state = BrowserState::default();
        state
            .threat_warnings
            .lock()
            .insert("3".into(), "bad.test".into());

        let warned = |tab: &str| state.threat_warnings.lock().get(tab).cloned();

        assert_eq!(warned("4"), None);
        assert_ne!(warned("3").as_deref(), Some("evil.test"));
        assert_eq!(warned("3").as_deref(), Some("bad.test"));

        state.threat_warnings.lock().remove("3");
        assert_eq!(warned("3"), None);
    }
}
