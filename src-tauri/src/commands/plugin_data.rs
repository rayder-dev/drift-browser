//! Bookmarks and history for plugins (`driftPlugin.bookmarks`, `.history`).
//!
//! Every command here is called from a plugin's own background webview and is
//! refused unless that plugin holds the matching permission (`authorize`).
//!
//! The rule that matters most: a plugin is never given a *hidden* bookmark, or
//! the name of a private folder, whatever state the hidden-bookmarks lock is in.
//! The browser's own pages see them once the password is entered, but the
//! password was given to the person, not to every program they installed. The
//! write commands treat a hidden bookmark's address as if nothing were there,
//! so they can neither change it nor tell whether it exists.

use serde::Serialize;
use tauri::{AppHandle, Manager, Webview};

use super::plugins::authorize;
use crate::bookmarks::folders::BookmarkFoldersState;
use crate::bookmarks::storage::{canonical_url, Bookmark, BookmarksState};
use crate::downloads::storage::{DownloadState, DownloadsState};
use crate::history::storage::{HistoryEntry, HistoryState};
use crate::plugins::manifest::PluginPermission;

const MAX_TITLE: usize = 300;
const MAX_URL: usize = 2048;
const MAX_QUERY: usize = 200;
const DEFAULT_HISTORY_RESULTS: usize = 100;
const MAX_HISTORY_RESULTS: usize = 1000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginBookmark {
    pub id: String,
    pub url: String,
    pub title: String,
    pub created_at: i64,
    pub folder_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginFolder {
    pub id: String,
    pub name: String,
    pub created_at: i64,
}

/// What a plugin may see of the bookmarks: none of the hidden ones.
fn open_bookmarks(all: Vec<Bookmark>) -> Vec<Bookmark> {
    all.into_iter().filter(|b| !b.hidden).collect()
}

/// Whether `url` is the address of a hidden bookmark.
fn is_hidden_url(all: &[Bookmark], url: &str) -> bool {
    let key = canonical_url(url);
    all.iter().any(|b| b.hidden && canonical_url(&b.url) == key)
}

/// An address a plugin may bookmark: a web page, not `javascript:`, `file:` or
/// a browser-internal address.
fn web_url(url: &str) -> Result<String, String> {
    let url = url.trim();
    if url.is_empty() || url.len() > MAX_URL {
        return Err("the address is empty or too long".to_string());
    }
    let parsed = tauri::Url::parse(url).map_err(|_| "not a valid address".to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("only http and https addresses can be bookmarked".to_string());
    }
    Ok(url.to_string())
}

fn clip_title(title: &str) -> String {
    title.trim().chars().take(MAX_TITLE).collect()
}

/// `bookmarks_read` permission: every bookmark that is not hidden.
#[tauri::command]
pub fn plugin_bookmarks_get(app: AppHandle, webview: Webview) -> Result<Vec<PluginBookmark>, String> {
    authorize(&app, &webview, PluginPermission::BookmarksRead)?;
    Ok(open_bookmarks(app.state::<BookmarksState>().list())
        .into_iter()
        .map(|b| PluginBookmark {
            id: b.id,
            url: b.url,
            title: b.title,
            created_at: b.created_at,
            folder_id: b.folder_id,
        })
        .collect())
}

/// `bookmarks_read` permission: the folders that are not private.
#[tauri::command]
pub fn plugin_bookmark_folders_get(
    app: AppHandle,
    webview: Webview,
) -> Result<Vec<PluginFolder>, String> {
    authorize(&app, &webview, PluginPermission::BookmarksRead)?;
    Ok(app
        .state::<BookmarkFoldersState>()
        .list()
        .into_iter()
        .filter(|f| !f.hidden)
        .map(|f| PluginFolder {
            id: f.id,
            name: f.name,
            created_at: f.created_at,
        })
        .collect())
}

/// `bookmarks_write` permission: saves a page. A page that is already
/// bookmarked stays as it is.
#[tauri::command]
pub fn plugin_bookmarks_add(
    app: AppHandle,
    webview: Webview,
    url: String,
    title: String,
) -> Result<(), String> {
    authorize(&app, &webview, PluginPermission::BookmarksWrite)?;
    let url = web_url(&url)?;
    let state = app.state::<BookmarksState>();
    if is_hidden_url(&state.list(), &url) {
        return Ok(());
    }
    let title = clip_title(&title);
    state.add(url.clone(), if title.is_empty() { url } else { title });
    super::bookmarks::broadcast(&app);
    Ok(())
}

/// `bookmarks_write` permission: removes a bookmark by address. `false` when
/// there was none (a hidden one counts as none).
#[tauri::command]
pub fn plugin_bookmarks_remove(app: AppHandle, webview: Webview, url: String) -> Result<bool, String> {
    authorize(&app, &webview, PluginPermission::BookmarksWrite)?;
    let state = app.state::<BookmarksState>();
    let key = canonical_url(&url);
    let exists = open_bookmarks(state.list())
        .iter()
        .any(|b| canonical_url(&b.url) == key);
    if !exists {
        return Ok(false);
    }
    state.remove_by_url(&url);
    super::bookmarks::broadcast(&app);
    Ok(true)
}

/// `bookmarks_write` permission: gives a bookmark a new name.
#[tauri::command]
pub fn plugin_bookmarks_rename(
    app: AppHandle,
    webview: Webview,
    url: String,
    title: String,
) -> Result<bool, String> {
    authorize(&app, &webview, PluginPermission::BookmarksWrite)?;
    let state = app.state::<BookmarksState>();
    let key = canonical_url(&url);
    let exists = open_bookmarks(state.list())
        .iter()
        .any(|b| canonical_url(&b.url) == key);
    let title = clip_title(&title);
    if !exists || title.is_empty() {
        return Ok(false);
    }
    state.rename_by_url(&url, &title);
    super::bookmarks::broadcast(&app);
    Ok(true)
}

/// `history_read` permission: the most recent visits, newest first, optionally
/// those matching `query`. At most 1000 at a time.
#[tauri::command]
pub fn plugin_history_search(
    app: AppHandle,
    webview: Webview,
    query: Option<String>,
    limit: Option<u32>,
) -> Result<Vec<HistoryEntry>, String> {
    authorize(&app, &webview, PluginPermission::HistoryRead)?;
    let limit = limit
        .map_or(DEFAULT_HISTORY_RESULTS, |n| n as usize)
        .clamp(1, MAX_HISTORY_RESULTS);
    let query: Option<String> = query
        .map(|q| q.trim().chars().take(MAX_QUERY).collect::<String>())
        .filter(|q| !q.is_empty());
    Ok(app.state::<HistoryState>().recent(query.as_deref(), limit))
}

/// `history_write` permission: forgets every visit to one page.
#[tauri::command]
pub fn plugin_history_remove(app: AppHandle, webview: Webview, url: String) -> Result<bool, String> {
    authorize(&app, &webview, PluginPermission::HistoryWrite)?;
    Ok(super::history::remove_history_entry(app, url))
}

// --- Downloads ---------------------------------------------------------------

/// A download as a plugin sees it: no local path, no page it came from.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginDownload {
    pub id: String,
    pub url: String,
    pub filename: String,
    pub state: DownloadState,
    pub started_at: i64,
    pub received_bytes: i64,
    pub total_bytes: Option<i64>,
}

/// `downloads_read` permission: every download in the list.
#[tauri::command]
pub fn plugin_downloads_list(app: AppHandle, webview: Webview) -> Result<Vec<PluginDownload>, String> {
    authorize(&app, &webview, PluginPermission::DownloadsRead)?;
    Ok(app
        .state::<DownloadsState>()
        .list()
        .into_iter()
        .map(|d| PluginDownload {
            id: d.id,
            url: d.url,
            filename: d.filename,
            state: d.state,
            started_at: d.started_at,
            received_bytes: d.received_bytes,
            total_bytes: d.total_bytes,
        })
        .collect())
}

/// `downloads_control` permission: `pause`, `resume`, `cancel` or `remove` one
/// download. Returns whether there was such a download.
#[tauri::command]
pub async fn plugin_downloads_control(
    app: AppHandle,
    webview: Webview,
    id: String,
    action: String,
) -> Result<bool, String> {
    authorize(&app, &webview, PluginPermission::DownloadsControl)?;
    if !matches!(action.as_str(), "pause" | "resume" | "cancel" | "remove") {
        return Err(format!("unknown download action \"{action}\""));
    }
    if app.state::<DownloadsState>().get(&id).is_none() {
        return Ok(false);
    }
    match action.as_str() {
        "pause" => super::downloads::pause_download(app, id).await,
        "resume" => super::downloads::resume_download(app, id),
        "cancel" => super::downloads::cancel_download(app, id).await,
        _ => super::downloads::remove_download(app, id),
    }
    Ok(true)
}

// --- Notifications -----------------------------------------------------------

const MAX_NOTICE_TITLE: usize = 80;
const MAX_NOTICE_BODY: usize = 300;

/// `notifications` permission: shows a short message inside the browser window
/// that was last used, headed by the plugin's name so it cannot pass for the
/// browser's own. Refused (`false`) once the plugin has shown a few in a minute.
#[tauri::command]
pub fn plugin_notify(
    app: AppHandle,
    webview: Webview,
    title: String,
    body: String,
) -> Result<bool, String> {
    let plugin_id = authorize(&app, &webview, PluginPermission::Notifications)?;
    let body: String = body.trim().chars().take(MAX_NOTICE_BODY).collect();
    let title: String = title.trim().chars().take(MAX_NOTICE_TITLE).collect();
    if title.is_empty() && body.is_empty() {
        return Err("a notification needs a title or a message".to_string());
    }
    if !app
        .state::<crate::plugins::ui::PluginUiState>()
        .allow_notice(&plugin_id, std::time::Instant::now())
    {
        return Ok(false);
    }
    let name = app
        .state::<crate::plugins::storage::PluginsState>()
        .get(&plugin_id)
        .map(|p| p.manifest.name)
        .unwrap_or(plugin_id);
    let window = crate::browser_window::focused(&app);
    tauri::Emitter::emit_to(
        &app,
        window.as_str(),
        "plugin-notify",
        serde_json::json!({ "plugin": name, "title": title, "body": body }),
    )
    .map_err(|e| e.to_string())?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bookmark(url: &str, hidden: bool) -> Bookmark {
        serde_json::from_value(serde_json::json!({
            "id": url,
            "url": url,
            "title": "t",
            "createdAt": 1,
            "hidden": hidden,
        }))
        .expect("a bookmark")
    }

    #[test]
    fn a_plugin_is_never_shown_a_hidden_bookmark() {
        let all = vec![bookmark("https://a.example/", false), bookmark("https://secret.example/", true)];
        let shown = open_bookmarks(all);
        assert_eq!(shown.len(), 1);
        assert_eq!(shown[0].url, "https://a.example/");
    }

    #[test]
    fn a_hidden_address_is_recognised_however_it_is_spelled() {
        let all = vec![bookmark("https://secret.example/page", true), bookmark("https://a.example/", false)];
        assert!(is_hidden_url(&all, "https://secret.example/page"));
        assert!(is_hidden_url(&all, "https://SECRET.example/page"));
        assert!(!is_hidden_url(&all, "https://a.example/"));
        assert!(!is_hidden_url(&all, "https://other.example/"));
    }

    #[test]
    fn only_web_addresses_can_be_bookmarked() {
        assert!(web_url("https://example.com/a").is_ok());
        assert!(web_url("  http://example.com  ").is_ok());
        assert!(web_url("javascript:alert(1)").is_err());
        assert!(web_url("file:///C:/secret.txt").is_err());
        assert!(web_url("browser://settings").is_err());
        assert!(web_url("").is_err());
        assert!(web_url("not a url").is_err());
        assert!(web_url(&format!("https://example.com/{}", "a".repeat(MAX_URL))).is_err());
    }

    #[test]
    fn titles_are_trimmed_and_bounded() {
        assert_eq!(clip_title("  hello  "), "hello");
        assert_eq!(clip_title(&"x".repeat(MAX_TITLE + 50)).chars().count(), MAX_TITLE);
    }
}
