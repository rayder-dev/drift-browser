use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

use crate::bookmarks::folders::{BookmarkFoldersState, Folder};
use crate::bookmarks::lock::HiddenLockState;
use crate::bookmarks::netscape;
use crate::bookmarks::storage::{Bookmark, BookmarksState};

#[tauri::command]
pub fn get_bookmarks(app: AppHandle) -> Vec<Bookmark> {
    visible_bookmarks(&app)
}

/// Every bookmark the browser may currently show.
///
/// With the hidden-bookmarks lock closed (see `bookmarks::lock`) that is
/// every bookmark *except* the hidden ones: they are not returned at all,
/// rather than returned and filtered in the page. A page cannot be trusted
/// to keep something it was handed — the bookmarks manager's own "Hidden"
/// toggle would otherwise reveal exactly what the password is there to keep
/// off the screen, one click and no password away.
fn visible_bookmarks(app: &AppHandle) -> Vec<Bookmark> {
    let all = app.state::<BookmarksState>().list();
    if app.state::<HiddenLockState>().is_open() {
        return all;
    }
    all.into_iter().filter(|b| !b.hidden).collect()
}

/// Broadcasts the list every open page should now be showing, and returns
/// it for the caller that triggered the change.
pub(crate) fn broadcast(app: &AppHandle) -> Vec<Bookmark> {
    let visible = visible_bookmarks(app);
    let _ = app.emit("bookmarks-changed", &visible);
    visible
}

/// Whether a password is set, and whether it has been entered this session.
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HiddenLockStatus {
    pub enabled: bool,
    pub unlocked: bool,
}

#[tauri::command]
pub fn get_hidden_lock_status(app: AppHandle) -> HiddenLockStatus {
    let lock = app.state::<HiddenLockState>();
    HiddenLockStatus {
        enabled: lock.is_set(),
        unlocked: lock.is_open(),
    }
}

/// Checks the password. `false` is a wrong password, not a failure — the
/// page says so and lets the user try again.
///
/// On success every open list is re-broadcast, since the hidden bookmarks
/// that were being withheld are now allowed on screen.
///
/// `(async)` on a non-`async` fn is what puts this on Tauri's thread pool
/// rather than the caller's thread, and it is required rather than tidy: a
/// plain `#[tauri::command]` runs *on the main thread*, and both halves of
/// checking a password are deliberately slow. Argon2id costs ~100ms and 64
/// MiB by design (see `bookmarks::lock::Kdf`), and a run of wrong guesses
/// earns a backoff sleep of up to eight seconds. On the main thread that is
/// not a slow command, it is a frozen browser — every tab stops rendering,
/// because they all pump the same message loop.
#[tauri::command(async)]
pub fn unlock_hidden_bookmarks(app: AppHandle, password: String) -> bool {
    let ok = app.state::<HiddenLockState>().unlock(&password);
    if ok {
        let _ = app.emit("bookmarks-changed", &visible_bookmarks(&app));
        notify_folders(&app);
        let _ = app.emit("hidden-lock-changed", get_hidden_lock_status(app.clone()));
    }
    ok
}

/// Closes the lock again without changing the password, and takes the
/// hidden bookmarks back off every open page.
#[tauri::command]
pub fn lock_hidden_bookmarks(app: AppHandle) {
    app.state::<HiddenLockState>().lock();
    let _ = app.emit("bookmarks-changed", &visible_bookmarks(&app));
    notify_folders(&app);
    let _ = app.emit("hidden-lock-changed", get_hidden_lock_status(app.clone()));
}

/// "Forgot the password?" on the hidden page.
///
/// A forgotten password used to mean the hidden bookmarks were out of reach
/// for good, with no way even to start over. This starts over: every hidden
/// bookmark and every private folder is deleted, and only then is the
/// password dropped -- so the reset can never be used to *see* what was
/// hidden, only to be rid of it and use the section again.
#[tauri::command]
pub fn reset_hidden_bookmarks(app: AppHandle) {
    let folders = app.state::<BookmarkFoldersState>();
    let private = folders.hidden_ids();
    let bookmarks = app.state::<BookmarksState>();
    let doomed: Vec<String> = bookmarks
        .list()
        .into_iter()
        .filter(|b| b.hidden || b.folder_id.as_ref().is_some_and(|id| private.contains(id)))
        .map(|b| b.url)
        .collect();
    if !doomed.is_empty() {
        bookmarks.remove_by_urls(&doomed);
    }
    for id in &private {
        folders.remove(id);
    }
    app.state::<HiddenLockState>().forget();
    let _ = app.emit("bookmarks-changed", &visible_bookmarks(&app));
    notify_folders(&app);
    let _ = app.emit("hidden-lock-changed", get_hidden_lock_status(app.clone()));
}

/// Sets, changes (`current` must match) or clears (`next` empty) the
/// password on the hidden-bookmarks page.
/// On the thread pool for the same reason as `unlock_hidden_bookmarks`:
/// setting a password derives one Argon2id hash, and verifying the current
/// one derives another.
#[tauri::command(async)]
pub fn set_hidden_lock_password(
    app: AppHandle,
    current: Option<String>,
    next: Option<String>,
) -> Result<(), String> {
    app.state::<HiddenLockState>()
        .set_password(current.as_deref(), next.as_deref())?;
    let _ = app.emit("hidden-lock-changed", get_hidden_lock_status(app.clone()));
    Ok(())
}

/// The user's own folders, in the order they were made — see
/// `bookmarks::folders` for why these sit alongside site grouping rather
/// than replacing it.
#[tauri::command]
pub fn get_bookmark_folders(app: AppHandle) -> Vec<Folder> {
    visible_folders(&app)
}

/// Every folder the browser may currently name, on the same rule as
/// `visible_bookmarks`: with the lock closed, a private folder is not sent
/// at all rather than sent and filtered in the page. Its *name* is part of
/// what the password is keeping off the screen.
fn visible_folders(app: &AppHandle) -> Vec<Folder> {
    let all = app.state::<BookmarkFoldersState>().list();
    if app.state::<HiddenLockState>().is_open() {
        return all;
    }
    all.into_iter().filter(|f| !f.hidden).collect()
}

/// Makes a folder (or hands back the one already called that).
///
/// `hidden` makes it a private folder — one that lives on the hidden
/// bookmarks page, and hides whatever is filed into it.
#[tauri::command]
pub fn create_bookmark_folder(
    app: AppHandle,
    name: String,
    hidden: bool,
) -> Result<Folder, String> {
    let folder = app.state::<BookmarkFoldersState>().create(&name, hidden)?;
    notify_folders(&app);
    Ok(folder)
}

/// Moves a folder between private and ordinary, taking its contents with it:
/// making a folder private hides everything in it, and making it ordinary
/// again puts all of it back on the bar. The alternative — flipping the
/// folder and leaving its bookmarks where they were — is the one outcome
/// nobody asks for.
#[tauri::command]
pub fn set_bookmark_folder_hidden(app: AppHandle, id: String, hidden: bool) -> Result<(), String> {
    app.state::<BookmarkFoldersState>()
        .set_hidden(&id, hidden)?;
    let urls: Vec<String> = app
        .state::<BookmarksState>()
        .list()
        .into_iter()
        .filter(|b| b.folder_id.as_deref() == Some(id.as_str()))
        .map(|b| b.url)
        .collect();
    if !urls.is_empty() {
        app.state::<BookmarksState>().set_hidden(&urls, hidden);
    }
    notify_folders(&app);
    broadcast(&app);
    Ok(())
}

#[tauri::command]
pub fn rename_bookmark_folder(app: AppHandle, id: String, name: String) -> Result<(), String> {
    app.state::<BookmarkFoldersState>().rename(&id, &name)?;
    notify_folders(&app);
    Ok(())
}

/// Deletes the folder, not what was in it: its bookmarks go back to being
/// unfiled (grouped by site, as they were before anyone filed them). A
/// folder is a way of arranging bookmarks, so removing one should never be
/// a way of losing them.
#[tauri::command]
pub fn delete_bookmark_folder(app: AppHandle, id: String) {
    app.state::<BookmarksState>().clear_folder(&id);
    app.state::<BookmarkFoldersState>().remove(&id);
    notify_folders(&app);
    broadcast(&app);
}

/// Files bookmarks into a folder, or (with no `folderId`) back out of one.
///
/// Filing into a private folder hides what was filed. That is half of the
/// invariant "everything in a private folder is hidden" (the other half is in
/// `set_bookmarks_hidden`), and it is also the useful shorthand: dropping a
/// bookmark into a private folder is how you put it away.
#[tauri::command]
pub fn set_bookmark_folder(
    app: AppHandle,
    urls: Vec<String>,
    folder_id: Option<String>,
) -> Vec<Bookmark> {
    app.state::<BookmarksState>()
        .set_folder(&urls, folder_id.as_deref());
    if let Some(id) = folder_id.as_deref() {
        if app.state::<BookmarkFoldersState>().is_hidden(id) {
            app.state::<BookmarksState>().set_hidden(&urls, true);
        }
    }
    broadcast(&app)
}

fn notify_folders(app: &AppHandle) {
    let _ = app.emit("bookmark-folders-changed", visible_folders(app));
}

/// Other Chromium-based browsers installed here that have bookmarks to
/// offer, with counts — see `bookmarks::chromium_import`. Cheap enough to
/// call on every visit to the bookmarks page: it reads a handful of local
/// JSON files and touches nothing else.
#[tauri::command]
pub fn list_import_sources() -> Vec<crate::bookmarks::chromium_import::ImportSource> {
    crate::bookmarks::chromium_import::available_sources()
}

/// Copies one browser's bookmarks in, returning how many were actually new.
/// `BookmarksState::add` already ignores a URL that's present, so importing
/// the same browser twice adds nothing the second time rather than
/// duplicating everything.
///
/// History comes across in the same click: the most recent visits from each
/// of that browser's profiles (see `chromium_import::read_history`). Off the
/// main thread, since reading thousands of rows from a database copy is real
/// work and a sync command runs on the thread every tab paints from.
#[tauri::command(async)]
pub fn import_from_browser(app: AppHandle, source: String) -> BrowserImportResult {
    let state = app.state::<BookmarksState>();
    let bookmarks = state.add_many(
        crate::bookmarks::chromium_import::read_source(&source)
            .into_iter()
            .map(|b| (b.url, b.title)),
    ) as u32;
    if bookmarks > 0 {
        broadcast(&app);
    }

    let visits = crate::bookmarks::chromium_import::read_history(&source)
        .into_iter()
        .map(|v| crate::history::storage::HistoryEntry {
            url: v.url,
            title: v.title.chars().take(300).collect(),
            visited_at: v.visited_at,
        })
        .collect();
    let history = app
        .state::<crate::history::storage::HistoryState>()
        .import(visits) as u32;

    BrowserImportResult { bookmarks, history }
}

/// What one import from another browser brought in.
#[derive(serde::Serialize)]
pub struct BrowserImportResult {
    pub bookmarks: u32,
    pub history: u32,
}

#[tauri::command]
pub fn add_bookmark(app: AppHandle, url: String, title: String) -> Vec<Bookmark> {
    app.state::<BookmarksState>().add(url, title);
    broadcast(&app)
}

/// Gives a saved bookmark a new name (the pencil on the bookmarks page). The
/// change is broadcast like every other, so the bar, the manager and the
/// folder lists all show it at once.
#[tauri::command]
pub fn rename_bookmark(app: AppHandle, url: String, title: String) -> Vec<Bookmark> {
    app.state::<BookmarksState>().rename_by_url(&url, &title);
    broadcast(&app)
}

/// Takes bookmarks off the bookmarks bar without deleting them — the bar's
/// own "hide" control, and the hidden page's "restore" (`hidden: false`).
///
/// A whole chip's worth of URLs arrives at once: the bar groups by site, so
/// hiding the YouTube chip means every YouTube bookmark behind it.
///
/// Restoring one that sits in a private folder takes it out of that folder
/// first — the other half of the invariant `set_bookmark_folder` keeps. A
/// bookmark cannot be both back on the bar and inside a folder that exists
/// to keep things off it, and of the two, the explicit "put this back" is
/// what the user just asked for.
#[tauri::command]
pub fn set_bookmarks_hidden(app: AppHandle, urls: Vec<String>, hidden: bool) -> Vec<Bookmark> {
    let bookmarks = app.state::<BookmarksState>();
    bookmarks.set_hidden(&urls, hidden);
    if !hidden {
        let private = app.state::<BookmarkFoldersState>().hidden_ids();
        let unfile: Vec<String> = bookmarks
            .list()
            .into_iter()
            .filter(|b| !b.hidden && b.folder_id.as_ref().is_some_and(|id| private.contains(id)))
            .map(|b| b.url)
            .collect();
        if !unfile.is_empty() {
            bookmarks.set_folder(&unfile, None);
        }
    }
    broadcast(&app)
}

/// Deletes several bookmarks in one go — a whole site's worth, from the
/// hidden page's per-site row.
#[tauri::command]
pub fn remove_bookmarks(app: AppHandle, urls: Vec<String>) -> Vec<Bookmark> {
    app.state::<BookmarksState>().remove_by_urls(&urls);
    broadcast(&app)
}

#[tauri::command]
pub fn remove_bookmark(app: AppHandle, url: String) -> Vec<Bookmark> {
    app.state::<BookmarksState>().remove_by_url(&url);
    broadcast(&app)
}

/// Prompts for a save location and writes every bookmark out in the
/// Netscape Bookmark File Format (see `bookmarks::netscape`) — the same
/// `.html` format Chrome/Firefox/Safari all use for their own
/// export/import, so the file round-trips with real browsers too.
#[tauri::command]
pub async fn export_bookmarks(app: AppHandle) -> Result<(), String> {
    let bookmarks = visible_bookmarks(&app);

    let (path_tx, path_rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_file_name("bookmarks.html")
        .add_filter("HTML", &["html", "htm"])
        .save_file(move |path| {
            let _ = path_tx.send(path);
        });
    let Some(path) = path_rx.await.map_err(|e| e.to_string())? else {
        return Ok(());
    };

    let contents = netscape::export(
        "Bookmarks",
        bookmarks
            .iter()
            .map(|b| (b.url.as_str(), b.title.as_str(), b.created_at)),
    );
    std::fs::write(path.into_path().map_err(|e| e.to_string())?, contents)
        .map_err(|e| e.to_string())
}

/// Prompts for a file to open, parses it as Netscape-format bookmarks, and
/// adds every entry not already bookmarked (`BookmarksState::add` is
/// idempotent per-URL, so re-importing the same file is harmless). Returns
/// how many were actually new.
#[tauri::command]
pub async fn import_bookmarks(app: AppHandle) -> Result<u32, String> {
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
    let entries = netscape::parse(&html);

    let state = app.state::<BookmarksState>();
    let mut rejected = 0u32;
    let mut accepted = Vec::new();
    for entry in entries {
        if !crate::url_policy::is_navigable(&entry.url) {
            rejected += 1;
            log::warn!(
                "skipping imported bookmark with unsupported URL: {}",
                entry.url
            );
            continue;
        }
        accepted.push((entry.url, entry.title));
    }
    if rejected > 0 {
        log::warn!("bookmark import skipped {rejected} entr(y/ies) with unsupported URLs");
    }
    let added = state.add_many(accepted) as u32;

    broadcast(&app);
    Ok(added)
}

/// Runs a bookmarklet: a bookmark whose URL is `javascript:`.
///
/// Deliberately *not* an extension of `navigate_to`, and deliberately not
/// taking the code as an argument.
///
/// `url_policy::ensure_navigable` refuses `javascript:` for a real reason:
/// every bookmark, including every one that arrived in an imported file from
/// another browser, funnels through that command, and a URL that executes
/// script must never be navigable by default. Relaxing it would have made
/// one imported entry enough to run arbitrary code in whatever page happened
/// to be open.
///
/// So this is a separate, explicit act, and the code it runs is looked up
/// **by id in the user's own bookmark store** rather than accepted from the
/// caller. The frontend cannot ask this to run something that is not a
/// bookmark, and the only way a bookmarklet runs is that someone clicked the
/// bookmark it lives in.
///
/// What it still is: arbitrary script in the page, with the page's
/// privileges. That is what a bookmarklet is for, and why it takes a click.
///
/// "The page's privileges" is only a bound worth having if the page is a web
/// page. An internal page (New Tab, History, Settings — see
/// `url_policy::is_web_content`) is on the app's own origin, where this
/// build's command surface has no ACL to restrict it and `eval` is not
/// subject to the document's CSP either. A bookmarklet run there would not
/// have the page's privileges, it would have the browser's. Since New Tab is
/// the tab every window starts on, that was the *likely* target rather than
/// an unlikely one: importing a bookmarks file with a `javascript:` entry in
/// it and clicking that entry was enough to reach the whole backend. The
/// target tab is therefore checked here, exactly as `plugin_bridge_send`
/// checks it before letting page-supplied script near a tab.
#[tauri::command]
pub fn run_bookmarklet(app: AppHandle, tab_id: String, bookmark_id: String) -> Result<(), String> {
    let tab_url = app
        .state::<crate::state::browser_state::BrowserState>()
        .tabs
        .lock()
        .iter()
        .find(|t| t.id == tab_id)
        .map(|t| t.url.clone())
        .ok_or_else(|| "tab not found".to_string())?;
    if !crate::url_policy::is_web_content(&tab_url) {
        return Err("Bookmarklets only run on web pages.".to_string());
    }

    // `visible_bookmarks`, not the raw store: while the hidden-bookmarks lock
    // is closed a hidden bookmark must not be reachable by id at all, the same
    // as it's withheld from every list this app hands to a page. Looking it
    // up in the raw list let a caller who merely knew (or guessed — ids are
    // sequential `{unix_ms}-{counter}`) a hidden bookmark's id run its script
    // without ever entering the password.
    let bookmark = visible_bookmarks(&app)
        .into_iter()
        .find(|b| b.id == bookmark_id)
        .ok_or_else(|| "That bookmark no longer exists.".to_string())?;

    let source = bookmark
        .url
        .strip_prefix("javascript:")
        .ok_or_else(|| "That bookmark is not a bookmarklet.".to_string())?;

    let decoded = percent_decode(source);

    let webview = app
        .get_webview(&crate::state::tab_state::tab_webview_label(&tab_id))
        .ok_or_else(|| "tab webview not found".to_string())?;

    webview
        .eval(format!("(function(){{{decoded}\n}})();"))
        .map_err(|e| e.to_string())
}

/// Minimal percent-decoding, UTF-8 aware.
///
/// `Url::parse` is no help here: it would keep the encoding, and the string
/// after `javascript:` is a program rather than a path or a query.
fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(byte) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(byte);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod bookmarklet_tests {
    use super::percent_decode;

    #[test]
    fn an_encoded_bookmarklet_is_decoded_back_to_source() {
        assert_eq!(percent_decode("alert(%22hi%22)%3B"), "alert(\"hi\");");
    }

    #[test]
    fn plain_source_is_left_alone() {
        assert_eq!(percent_decode("alert('hi')"), "alert('hi')");
    }

    #[test]
    fn multibyte_characters_survive() {
        assert_eq!(percent_decode("x='%D0%9F%D1%80'"), "x='Пр'");
    }

    #[test]
    fn a_malformed_escape_is_kept_rather_than_dropping_the_rest() {
        assert_eq!(percent_decode("a%zz b"), "a%zz b");
        assert_eq!(percent_decode("trailing%"), "trailing%");
    }
}

/// Checks every bookmark and reports which no longer lead anywhere.
///
/// Async and off the main thread by nature (it is all network). See
/// `bookmarks::link_check` for what counts as broken and why the answer is
/// deliberately conservative.
#[tauri::command]
pub async fn check_bookmark_links(
    app: AppHandle,
) -> Vec<crate::bookmarks::link_check::LinkCheckResult> {
    let bookmarks: Vec<(String, String, String)> = visible_bookmarks(&app)
        .into_iter()
        .map(|b| (b.id, b.url, b.title))
        .collect();

    crate::bookmarks::link_check::check_all(bookmarks).await
}
