use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2_16, ICoreWebView2_7, COREWEBVIEW2_PRINT_DIALOG_KIND_BROWSER,
};
use webview2_com::PrintToPdfCompletedHandler;
use windows::core::{Interface, HSTRING};

use crate::state::tab_state::tab_webview_label;

fn tab_webview(app: &AppHandle, id: &str) -> Result<tauri::Webview, String> {
    app.get_webview(&tab_webview_label(id))
        .ok_or_else(|| "tab webview not found".to_string())
}

/// Opens WebView2's own native print dialog (Ctrl+P) — no extra plumbing,
/// the simplest of the two print commands.
#[tauri::command]
pub fn show_print_ui(app: AppHandle, id: String) -> Result<(), String> {
    let webview = tab_webview(&app, &id)?;

    #[cfg(windows)]
    {
        webview
            .with_webview(move |platform_webview| {
                if let Ok(webview2) = unsafe { platform_webview.controller().CoreWebView2() } {
                    if let Ok(webview2_16) = webview2.cast::<ICoreWebView2_16>() {
                        let _ = unsafe {
                            webview2_16.ShowPrintUI(COREWEBVIEW2_PRINT_DIALOG_KIND_BROWSER)
                        };
                    }
                }
            })
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(windows))]
    {
        let _ = webview;
    }

    Ok(())
}

/// Prompts for a save location, then exports the tab's current page as a
/// PDF via WebView2's async `PrintToPdf`. Bridges the COM completion
/// callback (which fires on WebView2's own thread) back into this `async
/// fn` with a `tokio::sync::oneshot` channel — no other native feature in
/// this codebase needed an async COM completion before this one.
#[tauri::command]
pub async fn print_to_pdf(app: AppHandle, id: String) -> Result<(), String> {
    let webview = tab_webview(&app, &id)?;

    // Named after the page, as every browser does: "page.pdf" for everything
    // meant each save offered to overwrite the one before.
    let title = app
        .state::<crate::state::browser_state::BrowserState>()
        .tabs
        .lock()
        .iter()
        .find(|t| t.id == id)
        .map(|t| t.title.clone())
        .unwrap_or_default();
    let file_name = format!("{}.pdf", crate::site_app::safe_file_name(&title));

    let (path_tx, path_rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_file_name(&file_name)
        .add_filter("PDF", &["pdf"])
        .save_file(move |path| {
            let _ = path_tx.send(path);
        });
    let Some(path) = path_rx.await.map_err(|e| e.to_string())? else {
        return Ok(());
    };
    let path_string = path.to_string();

    #[cfg(windows)]
    {
        let (done_tx, done_rx) = tokio::sync::oneshot::channel();
        let done_tx = parking_lot::Mutex::new(Some(done_tx));
        webview
            .with_webview(move |platform_webview| {
                let Ok(webview2) = (unsafe { platform_webview.controller().CoreWebView2() }) else {
                    if let Some(tx) = done_tx.lock().take() {
                        let _ = tx.send(Err("no CoreWebView2".to_string()));
                    }
                    return;
                };
                let Ok(webview2_7) = webview2.cast::<ICoreWebView2_7>() else {
                    if let Some(tx) = done_tx.lock().take() {
                        let _ = tx.send(Err("PrintToPdf unavailable".to_string()));
                    }
                    return;
                };

                let handler =
                    PrintToPdfCompletedHandler::create(Box::new(move |result, success| {
                        let outcome = match result {
                            Ok(()) if success => Ok(()),
                            Ok(()) => Err("PrintToPdf did not complete successfully".to_string()),
                            Err(e) => Err(e.to_string()),
                        };
                        if let Some(tx) = done_tx.lock().take() {
                            let _ = tx.send(outcome);
                        }
                        Ok(())
                    }));

                let _ =
                    unsafe { webview2_7.PrintToPdf(&HSTRING::from(&path_string), None, &handler) };
            })
            .map_err(|e| e.to_string())?;

        done_rx.await.map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = webview;
        Ok(())
    }
}
