//! "Clear browsing data" — the on-demand counterpart to
//! `security::cleanup`'s clear-on-exit sweep.
//!
//! The exit sweep is scoped and deferred by design (it runs at the *next*
//! launch against the previous session's hosts, honouring a whitelist). This
//! one is the thing a user reaches for when they want data gone *now* and
//! says so explicitly: chosen kinds, chosen time range, no whitelist.
//!
//! Cookies, cache and site storage are cleared through WebView2's own
//! `ClearBrowsingDataInTimeRange`, which is the only API that can reach
//! them; history and the downloads list are this app's own records, cleared
//! directly. A run needs a live tab webview to reach the profile through —
//! there is always at least one, since the window is never left without a
//! tab.

use tauri::{AppHandle, Emitter, Manager};
use webview2_com::ClearBrowsingDataCompletedHandler;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Profile2, ICoreWebView2_13, COREWEBVIEW2_BROWSING_DATA_KINDS,
    COREWEBVIEW2_BROWSING_DATA_KINDS_ALL_DOM_STORAGE, COREWEBVIEW2_BROWSING_DATA_KINDS_ALL_SITE,
    COREWEBVIEW2_BROWSING_DATA_KINDS_CACHE_STORAGE, COREWEBVIEW2_BROWSING_DATA_KINDS_COOKIES,
    COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE,
};
use windows::core::Interface;

use crate::downloads::storage::DownloadsState;
use crate::history::storage::HistoryState;
use crate::state::browser_state::BrowserState;
use crate::state::tab_state::tab_webview_label;

/// Seconds of history each range covers. `None` means everything.
fn range_seconds(range: &str) -> Option<f64> {
    match range {
        "hour" => Some(3600.0),
        "day" => Some(24.0 * 3600.0),
        "week" => Some(7.0 * 24.0 * 3600.0),
        "month" => Some(30.0 * 24.0 * 3600.0),
        _ => None,
    }
}

/// Maps the UI's plain-language kinds onto WebView2's flags. "history" and
/// "downloads" have no WebView2 flag worth using — those lists are this
/// app's own, not the engine's — so they're handled separately by the
/// caller and contribute nothing here.
fn webview_kinds(kinds: &[String]) -> COREWEBVIEW2_BROWSING_DATA_KINDS {
    let mut flags = COREWEBVIEW2_BROWSING_DATA_KINDS(0);
    for kind in kinds {
        flags |= match kind.as_str() {
            "cookies" => {
                COREWEBVIEW2_BROWSING_DATA_KINDS_COOKIES
                    | COREWEBVIEW2_BROWSING_DATA_KINDS_ALL_DOM_STORAGE
            }
            "cache" => {
                COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE
                    | COREWEBVIEW2_BROWSING_DATA_KINDS_CACHE_STORAGE
            }
            "site-data" => COREWEBVIEW2_BROWSING_DATA_KINDS_ALL_SITE,
            _ => COREWEBVIEW2_BROWSING_DATA_KINDS(0),
        };
    }
    flags
}

/// Clears the selected kinds of browsing data over the selected time range.
///
/// `kinds` are `"history"`, `"downloads"`, `"cookies"`, `"cache"`,
/// `"site-data"`; `range` is `"hour"`, `"day"`, `"week"`, `"month"` or
/// anything else for "everything".
#[tauri::command]
pub fn clear_browsing_data(
    app: AppHandle,
    kinds: Vec<String>,
    range: String,
) -> Result<(), String> {
    if kinds.is_empty() {
        return Ok(());
    }
    let seconds = range_seconds(&range);

    if kinds.iter().any(|k| k == "history") {
        let history = app.state::<HistoryState>();
        // The text of the pages goes with them. Only the history page's own
        // "Clear history" used to empty it, so clearing from here left every
        // page's words searchable on the history page, under "Found in page
        // text", after the history itself was gone.
        let index = app.state::<crate::page_index::storage::PageIndexState>();
        match seconds {
            Some(window) => {
                let since = ((now_seconds() - window) * 1000.0) as i64;
                history.clear_since(since);
                index.clear_since(since);
            }
            None => {
                history.clear();
                index.clear();
            }
        }
        let _ = app.emit("history-changed", ());
    }

    if kinds.iter().any(|k| k == "downloads") {
        let downloads = app.state::<DownloadsState>();
        let removed = match seconds {
            Some(window) => downloads.clear_since(((now_seconds() - window) * 1000.0) as i64),
            None => downloads.clear(),
        };
        crate::commands::downloads::discard_partials(&removed);
        let _ = app.emit("downloads-changed", ());
    }

    let flags = webview_kinds(&kinds);
    if flags.0 == 0 {
        return Ok(());
    }

    #[cfg(windows)]
    {
        let webview = any_tab_webview(&app).ok_or("no tab webview to clear data through")?;
        let end = now_seconds();
        let start = seconds.map(|window| end - window).unwrap_or(0.0);
        clear_profile_of(&webview, flags, start, end)?;
        // The browser's own interface has a store of its own, and the icon of
        // every site visited was fetched through it: its disk cache holds
        // `https://that-site/favicon.ico` for each one, a list of visited
        // sites that "clear everything" used to leave on disk.
        clear_chrome_cache(&app, start, end);
    }

    Ok(())
}

/// Clears `flags` in the profile `webview` belongs to.
#[cfg(windows)]
fn clear_profile_of(
    webview: &tauri::Webview,
    flags: COREWEBVIEW2_BROWSING_DATA_KINDS,
    start: f64,
    end: f64,
) -> Result<(), String> {
    webview
        .with_webview(move |platform_webview| {
            let Ok(core) = (unsafe { platform_webview.controller().CoreWebView2() }) else {
                return;
            };
            let Ok(webview13) = core.cast::<ICoreWebView2_13>() else {
                return;
            };
            let Ok(profile) = (unsafe { webview13.Profile() }) else {
                return;
            };
            let Ok(profile2) = profile.cast::<ICoreWebView2Profile2>() else {
                return;
            };
            let handler = ClearBrowsingDataCompletedHandler::create(Box::new(|_result| Ok(())));
            if let Err(e) =
                unsafe { profile2.ClearBrowsingDataInTimeRange(flags, start, end, &handler) }
            {
                log::warn!("clear browsing data failed: {e}");
            }
        })
        .map_err(|e| e.to_string())
}

/// The disk cache and cookies of the browser's own interface webview, over a
/// time range. Not its DOM storage: that holds the theme and layout choices,
/// which are not browsing data.
#[cfg(windows)]
pub fn clear_chrome_cache(app: &AppHandle, start: f64, end: f64) {
    if let Some(chrome) = app.get_webview("main") {
        let flags = COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE | COREWEBVIEW2_BROWSING_DATA_KINDS_COOKIES;
        if let Err(e) = clear_profile_of(&chrome, flags, start, end) {
            log::warn!("could not clear the interface's own cache: {e}");
        }
    }
}

fn now_seconds() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

/// Any live ordinary tab's webview — they all share the profile this
/// clears, so it doesn't matter which one carries the call.
///
/// Never an incognito one: that tab's profile is the private one, so a
/// window whose first tab happened to be incognito cleared the private
/// session and reported success while every ordinary cookie stayed put.
#[cfg(windows)]
fn any_tab_webview(app: &AppHandle) -> Option<tauri::Webview> {
    let ids: Vec<String> = app
        .state::<BrowserState>()
        .tabs
        .lock()
        .iter()
        .filter(|t| !t.incognito)
        .map(|t| t.id.clone())
        .collect();
    ids.into_iter()
        .find_map(|id| app.get_webview(&tab_webview_label(&id)))
}
