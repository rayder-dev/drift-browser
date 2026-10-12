use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

use crate::downloads::jobs::{self, Probe, StartRequest};
use crate::downloads::manager::{discard_partial_file, DownloadManager};
use crate::downloads::media::{MediaCandidate, MediaSniffer};
use crate::downloads::storage::{DownloadEntry, DownloadState, DownloadsState};

/// Deletes the `.part` files of downloads that are being forgotten.
///
/// A completed download has none, and an in-progress one is still writing to
/// its own — that transfer is stopped through `cancel_download`, never
/// through the list. Everything else (paused, interrupted, failed) has bytes
/// on disk that nothing will point at again once its row is gone.
pub(crate) fn discard_partials(entries: &[DownloadEntry]) {
    for entry in entries {
        if matches!(
            entry.state,
            DownloadState::Paused | DownloadState::Interrupted | DownloadState::Failed
        ) {
            discard_partial_file(&entry.path);
        }
    }
}

/// A download as the downloads page gets it: the stored entry, plus what
/// (if anything) about it deserves a warning – worked out now rather than
/// stored, so turning the setting off or on applies to the whole list at once.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadView {
    #[serde(flatten)]
    entry: DownloadEntry,
    risk: Option<&'static str>,
}

#[tauri::command]
pub fn get_downloads(app: AppHandle) -> Vec<DownloadView> {
    let warn = app
        .state::<crate::settings::storage::SettingsState>()
        .settings
        .lock()
        .warn_risky_downloads;
    app.state::<DownloadsState>()
        .list()
        .into_iter()
        .map(|entry| {
            let risk = warn
                .then(|| crate::downloads::manager::risk_of(&entry.filename, &entry.url))
                .flatten();
            DownloadView { entry, risk }
        })
        .collect()
}

/// The streams the tab's page has loaded that could be downloaded — see
/// `downloads::media`. Empty until the page has played something.
#[tauri::command]
pub fn get_tab_media(app: AppHandle, tab_id: String) -> Vec<MediaCandidate> {
    app.state::<MediaSniffer>().list(&tab_id)
}

/// Reads one stream's playlist for the panel: its qualities, and whether it is
/// protected in a way that makes it undownloadable.
#[tauri::command]
pub async fn probe_media(app: AppHandle, tab_id: String, candidate_id: String) -> Result<Probe, String> {
    let candidate = app
        .state::<MediaSniffer>()
        .get(&tab_id, &candidate_id)
        .ok_or("that stream is no longer on the page")?;
    Ok(jobs::probe(&app, &tab_id, &candidate).await)
}

/// Starts downloading a stream the tab loaded (or, with `page`, the page itself
/// through yt-dlp). Returns the new download's id. See `downloads::jobs` for
/// the methods that are tried.
#[tauri::command]
pub async fn start_media_download(app: AppHandle, request: StartRequest) -> Result<String, String> {
    jobs::start(app, request).await
}

#[tauri::command]
pub fn clear_downloads(app: AppHandle) {
    let removed = app.state::<DownloadsState>().clear();
    discard_partials(&removed);
    let manager = app.state::<DownloadManager>();
    for entry in &removed {
        manager.forget(&entry.id);
    }
    let _ = app.emit("downloads-changed", ());
}

/// Removes a finished (or cancelled/failed) entry from the list. Does *not*
/// stop anything — for an in-progress download, use `cancel_download`
/// instead, which this itself refuses to substitute for (see there).
#[tauri::command]
pub fn remove_download(app: AppHandle, id: String) {
    if let Some(removed) = app.state::<DownloadsState>().remove(&id) {
        discard_partials(std::slice::from_ref(&removed));
        app.state::<DownloadManager>().forget(&removed.id);
    }
    let _ = app.emit("downloads-changed", ());
}

/// Stops the transfer (aborting its `tokio` task) and deletes its partial
/// file — see `DownloadManager::cancel`. The entry itself is kept, marked
/// `Cancelled`, rather than removed, so it still shows up in history.
#[tauri::command]
pub async fn cancel_download(app: AppHandle, id: String) {
    let manager = app.state::<DownloadManager>();
    manager.cancel(&app, &id).await;
}

/// Stops the transfer without deleting anything — `resume_download`
/// continues from exactly where this left off. See `DownloadManager::pause`.
#[tauri::command]
pub async fn pause_download(app: AppHandle, id: String) {
    let manager = app.state::<DownloadManager>();
    manager.pause(&app, &id).await;
}

/// Re-starts a `Paused`/`Interrupted`/`Failed` download, continuing from its
/// partial file via an HTTP Range request where the server supports it. See
/// `DownloadManager::resume`.
#[tauri::command]
pub fn resume_download(app: AppHandle, id: String) {
    // Fetching one of these again would not get the same file; see
    // `DownloadEntry::by_engine`.
    let by_engine = app
        .state::<crate::downloads::storage::DownloadsState>()
        .get(&id)
        .is_some_and(|e| e.by_engine);
    if by_engine {
        return;
    }
    app.state::<DownloadManager>().resume(app.clone(), &id);
}

/// Reveals a downloaded file in the OS file explorer. Best-effort: a missing
/// or moved file just means Explorer opens without anything selected rather
/// than surfacing an error.
///
/// Asks for a folder and stores it as `Settings::download_dir`. A command
/// rather than a frontend dialog call because the settings page is an
/// ordinary tab webview, and the folder picker plus the settings write
/// belong on the same side of the boundary.
///
/// Returns the chosen path, or `None` if the picker was dismissed — the
/// caller shows whatever is stored either way.
#[tauri::command]
pub async fn pick_download_dir(app: AppHandle) -> Result<Option<String>, String> {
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
        serde_json::from_value(serde_json::json!({ "downloadDir": as_string.clone() }))
            .map_err(|e| e.to_string())?,
    )?;
    Ok(Some(as_string))
}

/// The path is matched against the app's own download records rather than
/// being taken on trust. `.arg()` means there is no shell to inject into,
/// but Explorer does its own parsing of the `/select,` argument, and
/// "launch a file manager pointed at an arbitrary caller-supplied path" is
/// not something this command should offer — it exists only to reveal a
/// file this browser downloaded. Checking against the recorded entries
/// keeps the capability as narrow as its purpose.
#[tauri::command]
pub fn show_download_in_folder(app: AppHandle, path: String) -> Result<(), String> {
    let known = app
        .state::<DownloadsState>()
        .list()
        .into_iter()
        .any(|entry| entry.path == path);
    if !known {
        log::warn!("refusing to reveal a path that is not a recorded download: {path}");
        return Err("unknown download".to_string());
    }

    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(format!("/select,{path}"))
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
