//! Commands for the encrypted profile backup — see `backup` for the file
//! itself and what goes in it.
//!
//! The password never leaves this process: it is turned into a key, used, and
//! dropped. Nothing about a backup is remembered between calls, which is why
//! restoring asks for the file twice over (once to look inside it, once to
//! open it) rather than holding a decrypted profile in memory between the two
//! screens.

use std::path::PathBuf;

use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

use crate::backup;
use crate::profiles::storage::{ProfileDataDir, ProfilesState};

/// The extension the save dialog offers. Its own rather than `.zip` or
/// `.bak`: double-clicking one should not open an archiver that then shows a
/// user a file it cannot read and calls it damaged.
const EXTENSION: &str = "driftbackup";

/// The one backup path `restore_profile_backup` is currently willing to act
/// on, set by a successful `inspect_profile_backup` and consumed (single use)
/// by the restore that follows it.
///
/// This app has no ACL manifest for its own commands (see
/// `url_policy::is_app_host`): any document on the app's own origin can
/// invoke `restore_profile_backup` directly, with whatever `path`/`password`
/// it likes, wiping the real profile with no confirmation at this layer —
/// any "are you sure" is front-end only. `pick_open_path` goes through a
/// native OS file dialog, which a script cannot drive headlessly, so gating
/// restore on "this exact path just came back from a real dialog pick" is
/// the actual confirmation: it can't be reached without a human choosing a
/// file.
#[derive(Default)]
pub struct PendingRestore(std::sync::Mutex<Option<PathBuf>>);

fn profile_dir(app: &AppHandle) -> PathBuf {
    app.state::<ProfileDataDir>().0.clone()
}

fn profile_name(app: &AppHandle) -> String {
    let profiles = app.state::<ProfilesState>();
    let active = profiles.active_id();
    profiles
        .list()
        .into_iter()
        .find(|p| p.id == active)
        .map(|p| p.name)
        .unwrap_or_else(|| "This profile".to_string())
}

/// What a backup of this profile would contain, for the settings page.
#[tauri::command]
pub fn profile_backup_summary(app: AppHandle) -> backup::Summary {
    backup::summary(&profile_dir(&app))
}

async fn pick_save_path(app: &AppHandle, suggested: &str) -> Result<Option<PathBuf>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .add_filter("Drift backup", &[EXTENSION])
        .set_file_name(suggested)
        .save_file(move |path| {
            let _ = tx.send(path);
        });
    match rx.await.map_err(|e| e.to_string())? {
        Some(path) => Ok(Some(path.into_path().map_err(|e| e.to_string())?)),
        None => Ok(None),
    }
}

async fn pick_open_path(app: &AppHandle) -> Result<Option<PathBuf>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .add_filter("Drift backup", &[EXTENSION])
        .pick_file(move |path| {
            let _ = tx.send(path);
        });
    match rx.await.map_err(|e| e.to_string())? {
        Some(path) => Ok(Some(path.into_path().map_err(|e| e.to_string())?)),
        None => Ok(None),
    }
}

/// Writes a backup of the active profile. `None` means the save dialog was
/// dismissed, which is an answer rather than a failure.
///
/// Everything queued for writing is flushed first: settings changed a moment
/// ago live in the deferred writer for a few seconds (see
/// `atomic_file::Persister`), and a backup taken in that window would be a
/// backup of the state just before the change the user probably made *because*
/// they were about to back up.
#[tauri::command]
pub async fn export_profile_backup(
    app: AppHandle,
    password: String,
) -> Result<Option<String>, String> {
    let name = profile_name(&app);
    let suggested = format!(
        "{}.{EXTENSION}",
        name.chars()
            .map(|c| if c.is_alphanumeric() { c } else { '-' })
            .collect::<String>()
            .to_lowercase()
    );
    let Some(destination) = pick_save_path(&app, &suggested).await? else {
        return Ok(None);
    };

    crate::atomic_file::Persister::global().flush();
    let bytes = backup::create(&profile_dir(&app), &name, &password)?;
    std::fs::write(&destination, &bytes).map_err(|e| format!("Couldn’t save the backup: {e}"))?;
    Ok(Some(destination.to_string_lossy().to_string()))
}

/// What is inside a backup, without touching the profile.
///
/// The path travels back to the front end so the restore that follows opens
/// the same file the user was just shown — picking it twice would let them
/// confirm one file and restore another.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupPreview {
    pub path: String,
    pub manifest: backup::Manifest,
}

#[tauri::command]
pub async fn inspect_profile_backup(
    app: AppHandle,
    password: String,
) -> Result<Option<BackupPreview>, String> {
    let Some(path) = pick_open_path(&app).await? else {
        return Ok(None);
    };
    let bytes = std::fs::read(&path).map_err(|e| format!("Couldn’t read that file: {e}"))?;
    let manifest = backup::inspect(&password, &bytes)?;
    *app.state::<PendingRestore>().0.lock().unwrap() = Some(path.clone());
    Ok(Some(BackupPreview {
        manifest,
        path: path.to_string_lossy().to_string(),
    }))
}

/// Replaces this profile's data with a backup's, then restarts.
///
/// The restart is not a nicety. Every store in the app read its file once at
/// startup and has been the authority on that data ever since; left running,
/// the first thing that saved anything would write its in-memory copy back
/// over the restored file and undo the restore. Flushing first is the same
/// reasoning in the other direction — a queued write landing *after* the new
/// files were laid down would do exactly that.
#[tauri::command]
pub async fn restore_profile_backup(
    app: AppHandle,
    path: String,
    password: String,
) -> Result<backup::Restored, String> {
    let pending = app.state::<PendingRestore>().0.lock().unwrap().take();
    if pending.as_deref() != Some(std::path::Path::new(&path)) {
        return Err("Pick a backup file to inspect before restoring it.".to_string());
    }
    let bytes = std::fs::read(&path).map_err(|e| format!("Couldn’t read that file: {e}"))?;
    crate::atomic_file::Persister::global().flush();
    let restored = backup::restore(&profile_dir(&app), &password, &bytes)?;

    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(600)).await;
        tauri_plugin_single_instance::destroy(&app_handle);
        app_handle.restart();
    });
    Ok(restored)
}
