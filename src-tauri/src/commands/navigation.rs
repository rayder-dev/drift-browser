use tauri::{AppHandle, Manager, Url};

use crate::state::browser_state::BrowserState;

use crate::state::tab_state::tab_webview_label;

fn tab_webview(app: &AppHandle, id: &str) -> Result<tauri::Webview, String> {
    app.get_webview(&tab_webview_label(id))
        .ok_or_else(|| "tab webview not found".to_string())
}

/// `http_fallback`: the `https://` was guessed for an address typed without
/// a scheme, so the tab may retry over `http://` if the site turns out not
/// to serve HTTPS (see `error_page::http_fallback_target`).
#[tauri::command]
pub fn navigate_to(
    app: AppHandle,
    id: String,
    url: String,
    http_fallback: Option<bool>,
) -> Result<(), String> {
    crate::url_policy::ensure_navigable(&url)?;
    let parsed = Url::parse(&url).map_err(|e| e.to_string())?;
    let webview = tab_webview(&app, &id)?;
    remember_http_fallback(&app, &id, &parsed, http_fallback.unwrap_or(false));
    webview.navigate(parsed).map_err(|e| e.to_string())
}

/// The New Tab page's counterpart to `navigate_to`'s `http_fallback`: that
/// page navigates its own tab by assigning `location.href`, so it says
/// beforehand that the `https://` it is about to load was a guess. The tab
/// is the caller's own, taken from its webview label.
#[tauri::command]
pub fn expect_http_fallback(
    app: AppHandle,
    webview: tauri::Webview,
    url: String,
) -> Result<(), String> {
    let id = crate::suspension::tab_id_from_label(&webview)?;
    let parsed = Url::parse(&url).map_err(|e| e.to_string())?;
    remember_http_fallback(&app, &id, &parsed, true);
    Ok(())
}

fn remember_http_fallback(app: &AppHandle, id: &str, url: &Url, allowed: bool) {
    let state = app.state::<BrowserState>();
    let mut fallbacks = state.http_fallbacks.lock();
    if allowed && url.scheme() == "https" {
        fallbacks.insert(id.to_string(), url.to_string());
    } else {
        fallbacks.remove(id);
    }
}

/// Drives one of WebView2's native navigation methods on a tab.
///
/// These used to be `eval`'d as `history.back()` / `history.forward()` /
/// `location.reload()` / `window.stop()`, i.e. executed *as page script*,
/// which made the browser's own core controls depend on the page behaving:
/// * a page can shadow `history.back`, `location.reload` or `window.stop`
///   (trivially, and some sites do it to trap the back button), which
///   silently broke the toolbar buttons and their keyboard shortcuts;
/// * on an error page, `about:blank`, or any document whose script
///   environment failed to initialize, the `eval` simply did nothing;
/// * `history.back()` also walks the *document's* session history, which
///   is not necessarily the webview's own navigation history.
///
/// The native `ICoreWebView2` methods are authoritative, can't be shadowed
/// from script, and work regardless of what (or whether) the page loaded.
#[cfg(windows)]
fn with_core_webview<F>(app: &AppHandle, id: &str, action: F) -> Result<(), String>
where
    F: FnOnce(&webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2) + Send + 'static,
{
    let webview = tab_webview(app, id)?;
    webview
        .with_webview(move |platform_webview| {
            if let Ok(core) = unsafe { platform_webview.controller().CoreWebView2() } {
                action(&core);
            }
        })
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn go_back(app: AppHandle, id: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        with_core_webview(&app, &id, |core| unsafe {
            let _ = core.GoBack();
        })
    }
    #[cfg(not(windows))]
    {
        tab_webview(&app, &id)?
            .eval("history.back()")
            .map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub fn go_forward(app: AppHandle, id: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        with_core_webview(&app, &id, |core| unsafe {
            let _ = core.GoForward();
        })
    }
    #[cfg(not(windows))]
    {
        tab_webview(&app, &id)?
            .eval("history.forward()")
            .map_err(|e| e.to_string())
    }
}

/// Ctrl+F5 / Ctrl+Shift+R: reloads past the cache, so every file the page
/// uses is fetched again — what a developer or a stuck page needs when a
/// plain reload keeps serving the stale copy. A tab showing the browser's
/// error page retries its address, as a plain reload does.
#[tauri::command]
pub fn hard_reload(app: AppHandle, id: String) -> Result<(), String> {
    let on_error_page = app
        .state::<crate::state::browser_state::BrowserState>()
        .error_urls
        .lock()
        .contains_key(&id);
    if on_error_page {
        return reload(app, id);
    }
    #[cfg(windows)]
    {
        with_core_webview(&app, &id, |core| unsafe {
            use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
            use windows::core::HSTRING;
            let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
            let sent = core.CallDevToolsProtocolMethod(
                &HSTRING::from("Page.reload"),
                &HSTRING::from(r#"{"ignoreCache":true}"#),
                &done,
            );
            if sent.is_err() {
                let _ = core.Reload();
            }
        })
    }
    #[cfg(not(windows))]
    {
        reload(app, id)
    }
}

/// Ctrl+S: the engine's own "Save as" dialog for the page (complete page,
/// HTML only, or single file). Only reached from the browser's interface —
/// a page with focus gets Ctrl+S itself first, so a site that saves a draft
/// on it (Google Docs and the like) keeps doing so.
#[tauri::command]
pub fn save_page_as(app: AppHandle, id: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        with_core_webview(&app, &id, |core| unsafe {
            use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_25;
            use webview2_com::ShowSaveAsUICompletedHandler;
            use windows::core::Interface;
            if let Ok(core25) = core.cast::<ICoreWebView2_25>() {
                let done = ShowSaveAsUICompletedHandler::create(Box::new(|_, _| Ok(())));
                let _ = core25.ShowSaveAsUI(&done);
            }
        })
    }
    #[cfg(not(windows))]
    {
        let _ = (app, id);
        Ok(())
    }
}

#[tauri::command]
pub fn reload(app: AppHandle, id: String) -> Result<(), String> {
    let failed_url = app
        .state::<crate::state::browser_state::BrowserState>()
        .error_urls
        .lock()
        .get(&id)
        .cloned();
    if let Some(url) = failed_url {
        let parsed = Url::parse(&url).map_err(|e| e.to_string())?;
        return tab_webview(&app, &id)?
            .navigate(parsed)
            .map_err(|e| e.to_string());
    }

    #[cfg(windows)]
    {
        with_core_webview(&app, &id, |core| unsafe {
            let _ = core.Reload();
        })
    }
    #[cfg(not(windows))]
    {
        tab_webview(&app, &id)?
            .eval("location.reload()")
            .map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub fn stop(app: AppHandle, id: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        with_core_webview(&app, &id, |core| unsafe {
            let _ = core.Stop();
        })
    }
    #[cfg(not(windows))]
    {
        tab_webview(&app, &id)?
            .eval("window.stop()")
            .map_err(|e| e.to_string())
    }
}

/// Receives the feeds a page declares — see `crate::feeds`.
///
/// The tab is taken from the calling webview's own label, never from an
/// argument, the same discipline every other `page-bridge` command uses.
#[tauri::command]
pub fn report_page_feeds(
    app: AppHandle,
    webview: tauri::Webview,
    feeds: Vec<crate::feeds::Feed>,
) -> Result<(), String> {
    let tab_id = crate::suspension::tab_id_from_label(&webview)?;
    let feeds = crate::feeds::sanitize(feeds);
    {
        let state = app.state::<BrowserState>();
        let mut per_tab = state.page_feeds.lock();
        if feeds.is_empty() {
            per_tab.remove(&tab_id);
        } else {
            per_tab.insert(tab_id.clone(), feeds.clone());
        }
    }
    crate::browser_window::emit_to_tab_window(&app, &tab_id, "tab-feeds-changed", serde_json::json!({ "id": tab_id, "feeds": feeds }),
    );
    Ok(())
}

/// The feeds currently known for a tab. Read by the address bar when it
/// mounts or the active tab changes, since the event above only fires on a
/// page load it happened to be listening for.
#[tauri::command]
pub fn get_page_feeds(app: AppHandle, id: String) -> Vec<crate::feeds::Feed> {
    app.state::<BrowserState>()
        .page_feeds
        .lock()
        .get(&id)
        .cloned()
        .unwrap_or_default()
}

/// The text on the system clipboard, for the address bar's "Paste and go".
/// Read here rather than with `navigator.clipboard.readText`: in the
/// browser's own interface that asks the engine for a permission, and the
/// engine answers by drawing a prompt of its own.
#[tauri::command]
pub fn read_clipboard_text() -> Option<String> {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Foundation::{HANDLE, HGLOBAL};
        use windows::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, OpenClipboard};
        use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
        use windows::Win32::System::Ole::CF_UNICODETEXT;

        OpenClipboard(None).ok()?;
        let text = (|| {
            let handle: HANDLE = GetClipboardData(CF_UNICODETEXT.0 as u32).ok()?;
            let global = HGLOBAL(handle.0);
            let data = GlobalLock(global) as *const u16;
            if data.is_null() {
                return None;
            }
            let max = GlobalSize(global) / 2;
            let len = (0..max).take_while(|&i| *data.add(i) != 0).count();
            let text = String::from_utf16_lossy(std::slice::from_raw_parts(data, len));
            let _ = GlobalUnlock(global);
            Some(text)
        })();
        let _ = CloseClipboard();
        text
    }
    #[cfg(not(windows))]
    {
        None
    }
}
