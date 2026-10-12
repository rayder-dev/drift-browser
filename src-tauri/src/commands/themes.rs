//! The surface the Extensions page's "Themes" section and the pages that draw
//! a theme's scene talk to. What a theme may contain is decided in
//! `crate::themes`; this only picks a folder, asks that module, and tells every
//! open window when the list changed.

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

use crate::themes::{ThemeManifest, ThemesState};

/// A theme as the pages need it: everything in its manifest, plus whether
/// there is a scene to draw and a picture for the card.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeInfo {
    #[serde(flatten)]
    manifest: ThemeManifest,
    has_scene: bool,
    has_preview: bool,
}

fn info(manifest: ThemeManifest) -> ThemeInfo {
    ThemeInfo {
        has_scene: manifest.scene.is_some(),
        has_preview: manifest.wallpaper.is_some() || manifest.scene.is_some(),
        manifest,
    }
}

#[tauri::command]
pub fn list_themes(app: AppHandle) -> Vec<ThemeInfo> {
    app.state::<ThemesState>().list().into_iter().map(info).collect()
}

/// Asks for a theme's folder and installs it. `None` when the picker was
/// dismissed. The folder is chosen here, with the system's own dialog, rather
/// than named by the page: a page that could name any folder could ask the
/// browser to read any folder.
#[tauri::command]
pub async fn pick_and_install_theme(app: AppHandle) -> Result<Option<ThemeInfo>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().pick_folder(move |path| {
        let _ = tx.send(path);
    });
    let Some(folder) = rx.await.map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let folder = folder.into_path().map_err(|e| e.to_string())?;
    let installed = app.state::<ThemesState>().install(&folder)?;
    let _ = app.emit("themes-changed", ());
    Ok(Some(info(installed)))
}

#[tauri::command]
pub fn remove_theme(app: AppHandle, id: String) -> bool {
    let removed = app.state::<ThemesState>().remove(&id);
    if removed {
        let _ = app.emit("themes-changed", ());
    }
    removed
}

/// The scene as a `data:` URL for an `<img>`, or `None` for a theme with no
/// scene (or one that fails the check again on the way out).
#[tauri::command]
pub fn get_theme_scene(app: AppHandle, id: String) -> Option<String> {
    app.state::<ThemesState>().scene_data_url(&id)
}

#[tauri::command]
pub fn get_theme_preview(app: AppHandle, id: String) -> Option<String> {
    app.state::<ThemesState>().preview_data_url(&id)
}
