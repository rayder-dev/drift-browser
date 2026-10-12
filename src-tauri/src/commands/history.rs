use std::time::{SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

use crate::bookmarks::netscape;
use crate::history::storage::{HistoryEntry, HistoryState};

#[tauri::command]
pub fn get_history(
    app: AppHandle,
    query: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Vec<HistoryEntry> {
    let limit = limit.unwrap_or(500) as usize;
    let offset = offset.unwrap_or(0) as usize;
    app.state::<HistoryState>().recent_page(query.as_deref(), offset, limit)
}

#[tauri::command]
pub fn clear_history(app: AppHandle) {
    app.state::<HistoryState>().clear();
    app.state::<crate::page_index::storage::PageIndexState>()
        .clear();
}

/// Forgets one page: the address bar's "remove this suggestion", which takes
/// every visit to it.
///
/// Every browser has this, and for the same reason: the address bar
/// remembers what you typed and shows it back to you in front of whoever is
/// looking at the screen. Clearing the whole history to be rid of one line
/// is not a proportionate answer.
///
/// The history page deletes single rows instead — see
/// `remove_history_visit`, and `HistoryState::remove_visit` for why the two
/// are not the same operation.
#[tauri::command]
pub fn remove_history_entry(app: AppHandle, url: String) -> bool {
    let removed = app.state::<HistoryState>().remove_url(&url) > 0;
    app.state::<crate::page_index::storage::PageIndexState>()
        .remove_url(&url);
    if removed {
        let _ = app.emit("history-changed", ());
    }
    removed
}

/// Forgets one visit — one row of the history page, identified by the page
/// and the moment it was opened.
///
/// Answers `false` for a row that is already gone (deleted in another
/// window, swept by the clear-on-exit rule) rather than failing: the caller
/// wanted it gone, and it is.
#[tauri::command]
pub fn remove_history_visit(app: AppHandle, url: String, visited_at: i64) -> bool {
    let history = app.state::<HistoryState>();
    let removed = history.remove_visit(&url, visited_at);
    // The page's stored text goes once its last visit does: it could still
    // be found by searching the history page for a site no longer in it.
    let still_visited = history
        .recent(Some(&url), usize::MAX)
        .iter()
        .any(|e| e.url == url);
    if !still_visited {
        app.state::<crate::page_index::storage::PageIndexState>()
            .remove_url(&url);
    }
    if removed {
        let _ = app.emit("history-changed", ());
    }
    removed
}

/// Prompts for a save location and writes the full history out in the same
/// Netscape Bookmark File Format bookmarks use (see `bookmarks::netscape`)
/// — there's no universal *history* export format the way there is for
/// bookmarks, but reusing the bookmark one means the file is at least still
/// readable/importable by this app (and by any browser's bookmark importer,
/// which will just treat every visited page as a bookmark).
#[tauri::command]
pub async fn export_history(app: AppHandle) -> Result<(), String> {
    let entries = app.state::<HistoryState>().recent(None, usize::MAX);

    let (path_tx, path_rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_file_name("history.html")
        .add_filter("HTML", &["html", "htm"])
        .save_file(move |path| {
            let _ = path_tx.send(path);
        });
    let Some(path) = path_rx.await.map_err(|e| e.to_string())? else {
        return Ok(());
    };

    let contents = netscape::export(
        "History",
        entries
            .iter()
            .map(|e| (e.url.as_str(), e.title.as_str(), e.visited_at)),
    );
    std::fs::write(path.into_path().map_err(|e| e.to_string())?, contents)
        .map_err(|e| e.to_string())
}

/// Prompts for a file to open and merges its entries into history. Accepts
/// the same Netscape format `export_history` writes (or a real browser's
/// bookmark export) — entries without an `ADD_DATE` are stamped with the
/// import time instead of being dropped.
#[tauri::command]
pub async fn import_history(app: AppHandle) -> Result<u32, String> {
    let (path_tx, path_rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .add_filter("HTML", &["html", "htm"])
        .pick_file(move |path| {
            let _ = path_tx.send(path);
        });
    let Some(path) = path_rx.await.map_err(|e| e.to_string())? else {
        return Ok(0);
    };

    let html = std::fs::read_to_string(path.into_path().map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let entries: Vec<HistoryEntry> = netscape::parse(&html)
        .into_iter()
        .filter(|e| {
            let ok = crate::url_policy::is_navigable(&e.url);
            if !ok {
                log::warn!(
                    "skipping imported history entry with unsupported URL: {}",
                    e.url
                );
            }
            ok
        })
        .map(|e| HistoryEntry {
            url: e.url,
            title: e.title,
            visited_at: e.add_date.map(|secs| secs * 1000).unwrap_or(now_ms),
        })
        .collect();

    let added = app.state::<HistoryState>().import(entries);
    Ok(added as u32)
}
