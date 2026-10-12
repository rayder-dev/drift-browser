use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

use crate::images;
use crate::profiles::storage::{Profile, ProfilesRoot, ProfilesState};

/// Asks for an image file. `None` means the user closed the dialog, which is
/// an answer rather than a failure — every caller treats it as "nothing to
/// do" rather than as an error to report.
pub async fn pick_image_for_wallpaper(
    app: &AppHandle,
) -> Result<Option<std::path::PathBuf>, String> {
    pick_image(app).await
}

async fn pick_image(app: &AppHandle) -> Result<Option<std::path::PathBuf>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .add_filter("Images", &["png", "jpg", "jpeg", "gif", "webp"])
        .pick_file(move |path| {
            let _ = tx.send(path);
        });
    let picked = rx.await.map_err(|e| e.to_string())?;
    match picked {
        Some(path) => Ok(Some(path.into_path().map_err(|e| e.to_string())?)),
        None => Ok(None),
    }
}

/// Whether `id` names a profile that actually exists — the same check
/// `switch_profile`'s doc comment explains the need for. `images::avatar_path`
/// joins `id` straight onto the profiles root as a directory name, and
/// `Path::join` honours `..` components, so every command below that turns
/// an `id` into a path calls this first: without it, an `id` like
/// `../../somewhere` would read, overwrite, or delete files outside the
/// profiles directory entirely, under whatever name `avatar_path` looks for.
fn profile_exists(app: &AppHandle, id: &str) -> bool {
    app.state::<ProfilesState>()
        .list()
        .iter()
        .any(|p| p.id == id)
}

/// The picture shown for a profile — and where it is framed inside the
/// circle — or `None` for the ones still using their coloured initial.
#[tauri::command]
pub fn get_profile_avatar(app: AppHandle, id: String) -> Option<images::StoredImage> {
    if !profile_exists(&app, &id) {
        return None;
    }
    let root = &app.state::<ProfilesRoot>().0;
    images::stored(&images::avatar_path(root, &id))
}

/// Frames a profile's picture. A face off to one side of a photograph is the
/// ordinary case, and a 26-pixel circle cropped to the middle of it usually
/// contains a shoulder.
#[tauri::command]
pub fn set_profile_avatar_position(
    app: AppHandle,
    id: String,
    x: f32,
    y: f32,
) -> Result<(), String> {
    if !profile_exists(&app, &id) {
        return Err("That profile no longer exists.".into());
    }
    let path = {
        let root = &app.state::<ProfilesRoot>().0;
        images::avatar_path(root, &id)
    };
    images::set_focus(&path, images::Focus { x, y })?;
    let _ = app.emit("profiles-changed", ());
    Ok(())
}

/// Picks a picture for a profile. Resolves to `false` when the dialog was
/// dismissed, so the caller can tell "cancelled" from "done".
#[tauri::command]
pub async fn set_profile_avatar(app: AppHandle, id: String) -> Result<bool, String> {
    let Some(source) = pick_image(&app).await? else {
        return Ok(false);
    };
    if !profile_exists(&app, &id) {
        return Err("That profile no longer exists.".into());
    }
    let destination = {
        let root = &app.state::<ProfilesRoot>().0;
        images::avatar_path(root, &id)
    };
    images::store(&source, &destination)?;
    let _ = app.emit("profiles-changed", ());
    Ok(true)
}

/// Undoes the last `set_profile_avatar`: back to the picture it replaced, or
/// to the coloured initial if the profile had none. Picking drops the user
/// straight into framing the new picture, and Cancel there means the picture
/// too, not just the framing.
#[tauri::command]
pub fn restore_profile_avatar(app: AppHandle, id: String) {
    if !profile_exists(&app, &id) {
        return;
    }
    let path = {
        let root = &app.state::<ProfilesRoot>().0;
        images::avatar_path(root, &id)
    };
    images::restore(&path);
    let _ = app.emit("profiles-changed", ());
}

/// Back to the coloured initial.
#[tauri::command]
pub fn clear_profile_avatar(app: AppHandle, id: String) {
    if !profile_exists(&app, &id) {
        return;
    }
    let path = {
        let root = &app.state::<ProfilesRoot>().0;
        images::avatar_path(root, &id)
    };
    images::remove(&path);
    let _ = app.emit("profiles-changed", ());
}

#[tauri::command]
pub fn list_profiles(app: AppHandle) -> Vec<Profile> {
    app.state::<ProfilesState>().list()
}

#[tauri::command]
pub fn get_active_profile(app: AppHandle) -> String {
    app.state::<ProfilesState>().active_id()
}

#[tauri::command]
pub fn create_profile(app: AppHandle, name: String) -> Profile {
    app.state::<ProfilesState>().create(name, None)
}

#[tauri::command]
pub fn rename_profile(app: AppHandle, id: String, name: String) {
    app.state::<ProfilesState>().rename(&id, name);
}

/// Removes a profile from the list. Its directory is deliberately left on
/// disk — see `ProfilesState::remove`.
///
/// Removing the profile you are *in* restarts the app, for exactly the
/// reason `switch_profile` below does: every piece of profile-scoped state
/// (history, bookmarks, downloads, settings, and every webview's storage) is
/// bound to a directory at startup and cannot be hot-swapped. Without the
/// restart the session carried on reading and writing the removed profile's
/// directory while `profiles.json` already pointed at the fallback — so an
/// afternoon of browsing after the removal landed in a profile the list no
/// longer had, and vanished at the next launch.
#[tauri::command]
pub fn remove_profile(app: AppHandle, id: String) {
    let profiles = app.state::<ProfilesState>();
    let was_active = profiles.active_id() == id;
    let existed = profiles.list().iter().any(|p| p.id == id);
    profiles.remove(&id);
    let removed = existed && !profiles.list().iter().any(|p| p.id == id);
    if removed {
        let root = app.state::<ProfilesRoot>().0.clone();
        crate::profiles::storage::discard_profile_dir(&root, &id);
    }
    if was_active && removed {
        crate::atomic_file::Persister::global().flush();
        tauri_plugin_single_instance::destroy(&app);
        app.restart();
    }
}

/// Waiting for the chrome's answer to `flush-session`; see `switch_profile`.
static SESSION_FLUSHED: std::sync::Mutex<Option<tokio::sync::oneshot::Sender<()>>> =
    std::sync::Mutex::new(None);

/// The chrome's answer to `flush-session`: the session and window position
/// are on disk.
#[tauri::command]
pub fn session_flushed() {
    if let Some(tx) = SESSION_FLUSHED.lock().unwrap_or_else(|e| e.into_inner()).take() {
        let _ = tx.send(());
    }
}

/// Switches the active profile and restarts the app so every profile-scoped
/// piece of state (history/bookmarks/downloads/permissions/settings, and
/// WebView2's own cookie/cache storage) reloads from the new profile's own
/// directory — see `lib.rs`'s `setup()`, which resolves all of those from
/// `profiles/<active_id>/` under the app config dir. A real restart is
/// simpler, and no less honest, than re-plumbing every one of those
/// singletons (plus every open tab's WebView2 data directory, fixed at
/// webview-creation time) to support being hot-swapped live.
///
/// The id is checked against the actual profile list first: it becomes a
/// directory name (`profiles/<id>/`) that every piece of profile-scoped
/// state is then loaded from and written to, so an id that no profile has —
/// `../..`, or simply a typo — would silently point the whole app's storage
/// somewhere it doesn't belong, and `profiles.json` would persist that for
/// every later launch.
///
/// The open window is saved first. A restart skips the window's close
/// handler, which is where the session and the window's position are written
/// on an ordinary exit, so whatever changed in the last few seconds before
/// the switch (the periodic save waits for a quiet moment) was lost. The
/// chrome is asked to save (`flush-session`) and answers with
/// `session_flushed`; a chrome that does not answer in time does not hold the
/// switch up.
#[tauri::command]
pub async fn switch_profile(app: AppHandle, id: String) -> Result<(), String> {
    if !app.state::<ProfilesState>().list().iter().any(|p| p.id == id) {
        return Err(format!("no profile with id \"{id}\""));
    }

    let (tx, rx) = tokio::sync::oneshot::channel();
    *SESSION_FLUSHED.lock().unwrap_or_else(|e| e.into_inner()) = Some(tx);
    if app.emit_to("main", "flush-session", ()).is_ok() {
        let _ = tokio::time::timeout(std::time::Duration::from_secs(3), rx).await;
    }
    SESSION_FLUSHED.lock().unwrap_or_else(|e| e.into_inner()).take();

    let profiles = app.state::<ProfilesState>();
    profiles.set_active(id);
    crate::atomic_file::Persister::global().flush();
    tauri_plugin_single_instance::destroy(&app);
    app.restart();
}
