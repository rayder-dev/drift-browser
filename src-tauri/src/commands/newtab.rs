use tauri::{AppHandle, Emitter, Manager};

use crate::history::storage::HistoryState;
use crate::images;
use crate::newtab::storage::NewTabShortcutsState;
use crate::profiles::storage::ProfileDataDir;

/// The New Tab wallpaper — the picture, and where it is framed — or `None`
/// when there isn't one.
///
/// Per profile, deliberately: the picture on the New Tab page is the most
/// visible thing in the browser, and it is how someone tells at a glance
/// which profile they are in — the same reason the profiles have colours.
#[tauri::command]
pub fn get_newtab_wallpaper(app: AppHandle) -> Option<images::StoredImage> {
    let dir = &app.state::<ProfileDataDir>().0;
    images::stored(&images::wallpaper_path(dir))
}

#[tauri::command]
pub async fn set_newtab_wallpaper(app: AppHandle) -> Result<bool, String> {
    let Some(source) = crate::commands::profiles::pick_image_for_wallpaper(&app).await? else {
        return Ok(false);
    };
    let destination = {
        let dir = &app.state::<ProfileDataDir>().0;
        images::wallpaper_path(dir)
    };
    images::store(&source, &destination)?;
    let _ = app.emit("newtab-wallpaper-changed", ());
    Ok(true)
}

/// Undoes the last `set_newtab_wallpaper`: back to the picture it replaced,
/// or to no wallpaper at all if it was the first one.
///
/// Choosing a picture drops the user straight into positioning it, so Cancel
/// there is the only "I didn't want this one" there is — and it used to keep
/// the new picture and merely forget the drag.
#[tauri::command]
pub fn restore_newtab_wallpaper(app: AppHandle) {
    let path = {
        let dir = &app.state::<ProfileDataDir>().0;
        images::wallpaper_path(dir)
    };
    images::restore(&path);
    let _ = app.emit("newtab-wallpaper-changed", ());
}

/// Frames the wallpaper: which part of it stays in view once it has been
/// scaled to fill the window.
///
/// The event goes out because a window can have several New Tab pages open
/// at once, and a picture that moved in one of them while sitting still in
/// the others would look like a bug in whichever the user checked second.
#[tauri::command]
pub fn set_newtab_wallpaper_position(app: AppHandle, x: f32, y: f32) -> Result<(), String> {
    let path = {
        let dir = &app.state::<ProfileDataDir>().0;
        images::wallpaper_path(dir)
    };
    images::set_focus(&path, images::Focus { x, y })?;
    let _ = app.emit("newtab-wallpaper-changed", ());
    Ok(())
}

#[tauri::command]
pub fn clear_newtab_wallpaper(app: AppHandle) {
    let path = {
        let dir = &app.state::<ProfileDataDir>().0;
        images::wallpaper_path(dir)
    };
    images::remove(&path);
    let _ = app.emit("newtab-wallpaper-changed", ());
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutSite {
    pub url: String,
    pub label: String,
    pub pinned: bool,
}

/// New Tab page's shortcut grid: manually pinned shortcuts first (in the
/// order they were pinned), then the most-visited history entries — minus
/// anything removed via `remove_new_tab_shortcut` (whether that removal was
/// of a pinned entry or a history-derived one) — filling up to `limit`.
#[tauri::command]
pub fn get_new_tab_shortcuts(app: AppHandle, limit: usize) -> Vec<ShortcutSite> {
    // Clamped before it ever reaches `Vec::with_capacity`: `limit` is an IPC
    // argument, and an unclamped `usize::MAX`-shaped value there panics the
    // whole process with a capacity overflow rather than just this call. New
    // Tab never asks for more than a couple dozen; 200 leaves headroom
    // without leaving the allocator open to whatever a caller sends.
    let limit = limit.min(200);
    let shortcuts_state = app.state::<NewTabShortcutsState>();
    let pinned = shortcuts_state.pinned();
    let hidden = shortcuts_state.hidden();

    let mut seen = std::collections::HashSet::new();
    let mut sites = Vec::with_capacity(limit);

    for p in pinned {
        if sites.len() >= limit {
            break;
        }
        if !seen.insert(p.url.clone()) {
            continue;
        }
        sites.push(ShortcutSite {
            url: p.url,
            label: p.label,
            pinned: true,
        });
    }

    if sites.len() < limit {
        let history_state = app.state::<HistoryState>();
        let candidates = history_state.top_sites(limit + hidden.len() + seen.len());
        for site in candidates {
            if sites.len() >= limit {
                break;
            }
            if hidden.contains(&site.url) || !seen.insert(site.url.clone()) {
                continue;
            }
            sites.push(ShortcutSite {
                url: site.url,
                label: site.label,
                pinned: false,
            });
        }
    }

    sites
}

/// Adds (or, if already pinned, relabels) a manual shortcut. `url` goes
/// through the same navigability check as any other chrome-initiated
/// navigation — a shortcut is only useful if clicking it actually goes
/// somewhere.
#[tauri::command]
pub fn add_new_tab_shortcut(app: AppHandle, url: String, label: String) -> Result<(), String> {
    crate::url_policy::ensure_navigable(&url)?;
    app.state::<NewTabShortcutsState>().pin(url, label);
    Ok(())
}

/// Removes a shortcut from the grid — pinned or history-derived, the New
/// Tab page doesn't distinguish at the point of clicking "remove".
#[tauri::command]
pub fn remove_new_tab_shortcut(app: AppHandle, url: String) {
    app.state::<NewTabShortcutsState>().remove(&url);
}
