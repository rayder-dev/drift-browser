//! The settings panel's view of `crate::sync`.

use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

use crate::sync::{SyncReport, SyncState};

/// What the panel shows when nothing has been synced yet in this session:
/// the device's own identity, and when it last managed a sync.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub device_id: String,
    /// Milliseconds since the epoch, or 0 for "never".
    pub last_sync_at: i64,
}

#[tauri::command]
pub fn get_sync_status(app: AppHandle) -> SyncStatus {
    let state = app.state::<SyncState>();
    SyncStatus {
        device_id: state.device_id(),
        last_sync_at: state.last_sync_at(),
    }
}

/// Syncs now, rather than waiting for the interval.
///
/// Run on a blocking thread: the merge is CPU work over every bookmark and
/// visit, and the transport is a file system that may be a network share.
/// On the main thread this would freeze the window for as long as the slower
/// of the two takes, which on a cold cloud folder is seconds.
#[tauri::command]
pub async fn sync_now(app: AppHandle) -> Result<SyncReport, String> {
    tauri::async_runtime::spawn_blocking(move || crate::sync::run_sync(&app))
        .await
        .map_err(|e| e.to_string())?
}

/// Opens a folder picker and stores the choice as `sync_folder`.
///
/// Writes the setting here rather than handing the path back for the page to
/// save, exactly as `downloads::pick_download_dir` does — one round trip, and
/// no window in which the dialog has been answered but the setting has not
/// been written.
#[tauri::command]
pub async fn pick_sync_folder(app: AppHandle) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().pick_folder(move |path| {
        let _ = tx.send(path);
    });
    let Some(folder) = rx.await.map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let path = folder.into_path().map_err(|e| e.to_string())?;
    let as_string = path.to_string_lossy().to_string();

    super::settings::update_settings(
        app,
        serde_json::from_value(serde_json::json!({ "syncFolder": as_string.clone() }))
            .map_err(|e| e.to_string())?,
    )?;
    Ok(Some(as_string))
}
