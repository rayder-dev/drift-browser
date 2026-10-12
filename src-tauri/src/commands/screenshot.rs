use parking_lot::Mutex;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

/// Holds the most recently captured screenshot's data URL between
/// `capture_screenshot` returning it to the trigger site and the editor tab
/// (opened right after) picking it up via `take_pending_screenshot` on
/// mount. A plain app-managed slot rather than passing the (multi-MB) data
/// URL through the new tab's own creation URL/query string.
#[derive(Default)]
pub struct PendingScreenshot(pub Mutex<Option<String>>);

/// Captures the tab's current viewport and stashes it in `PendingScreenshot`
/// for the screenshot editor tab to pick up, in addition to returning it
/// directly (the caller opens the editor tab itself; the stash exists so
/// that *new* tab's own mount effect has something to fetch).
#[tauri::command]
pub async fn capture_screenshot(app: AppHandle, id: String) -> Result<String, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let app_for_capture = app.clone();
    app.run_on_main_thread(move || {
        crate::screenshot::capture(&app_for_capture, &id, move |result| {
            let _ = tx.send(result);
        });
    })
    .map_err(|e| e.to_string())?;

    let data_url = rx
        .await
        .map_err(|_| "screenshot capture was dropped".to_string())??;
    *app.state::<PendingScreenshot>().0.lock() = Some(data_url.clone());
    Ok(data_url)
}

/// Returns and clears the last captured screenshot — called once by the
/// editor tab on mount.
#[tauri::command]
pub fn take_pending_screenshot(app: AppHandle) -> Option<String> {
    app.state::<PendingScreenshot>().0.lock().take()
}

/// Captures the tab's *entire* scrollable page as viewport tiles (see
/// `crate::screenshot::capture_full_page`) for the frontend to stitch into
/// one image (`src/lib/screenshotStitch.ts`) before handing it to
/// `stash_screenshot` — unlike `capture_screenshot`, this doesn't stash
/// anything itself, since a raw tile array isn't what the editor tab
/// expects to find in `PendingScreenshot`.
#[tauri::command]
pub async fn capture_full_page_screenshot(
    app: AppHandle,
    id: String,
) -> Result<crate::screenshot::FullPageCapture, String> {
    crate::screenshot::capture_full_page(&app, &id).await
}

/// Stashes an already-assembled data URL for the screenshot editor tab to
/// pick up — the second half of what `capture_screenshot` does in one step,
/// split out so the full-page flow (capture tiles, stitch on the frontend,
/// *then* stash) can reuse the same `PendingScreenshot` hand-off the editor
/// already knows how to read from, instead of teaching it a second source.
#[tauri::command]
pub fn stash_screenshot(app: AppHandle, data_url: String) {
    *app.state::<PendingScreenshot>().0.lock() = Some(data_url);
}

/// Prompts for a save location and writes the (already-annotated, already
/// PNG-encoded) image the editor hands back. Same dialog pattern as
/// `commands::print::print_to_pdf`. Returns whether the user actually saved
/// (vs. cancelled), so the editor can show a confirmation only when
/// something really happened.
#[tauri::command]
pub async fn save_screenshot(app: AppHandle, data_url: String) -> Result<bool, String> {
    let bytes = decode_data_url(&data_url)?;

    let (path_tx, path_rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_file_name("screenshot.png")
        .add_filter("PNG", &["png"])
        .save_file(move |path| {
            let _ = path_tx.send(path);
        });
    let Some(path) = path_rx.await.map_err(|e| e.to_string())? else {
        return Ok(false);
    };

    tokio::fs::write(path.to_string(), bytes)
        .await
        .map_err(|e| e.to_string())?;
    Ok(true)
}

/// Strips the `data:image/png;base64,` prefix (or any `data:...;base64,`
/// prefix — the editor always sends PNG, but this doesn't hardcode that
/// assumption) and decodes the rest.
fn decode_data_url(data_url: &str) -> Result<Vec<u8>, String> {
    use base64::engine::general_purpose::STANDARD;
    use base64::Engine;

    let encoded = data_url
        .split_once(",")
        .map(|(_, rest)| rest)
        .ok_or("not a data URL")?;
    STANDARD.decode(encoded).map_err(|e| e.to_string())
}
