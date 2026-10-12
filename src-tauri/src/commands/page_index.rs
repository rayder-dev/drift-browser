//! Commands for `crate::page_index` — one called by page JS, one by the
//! History page.

use tauri::{AppHandle, Manager, Webview};

use crate::page_index::storage::{PageIndexState, PageTextHit};
use crate::settings::storage::SettingsState;
use crate::state::browser_state::BrowserState;

/// A caller-supplied `title` this app will hold on to indefinitely. Only a
/// shape check — the actual content is free-form — but without *some* cap a
/// page could grow the in-memory index and `page_index.json` on disk without
/// bound, the same way `text` is already capped at `MAX_TEXT_CHARS`.
const MAX_TITLE_CHARS: usize = 512;

/// Receives one page's visible text from `page_index::EXTRACT_SCRIPT`.
///
/// Reached from page context through the `page-bridge` plugin, so — like
/// every other command on that bridge — nothing the caller says about *who*
/// it is may be trusted. The tab id is taken from the webview's own label,
/// never from an argument, and both the incognito flag and the `url` this
/// entry is filed under are looked up against `BrowserState` rather than
/// accepted from the page.
///
/// `url` used to be taken from the caller on the reasoning that
/// `location.href` in the page is the page's own address, so "a page lying
/// about it can only mislabel its own entry" — but nothing enforced that the
/// argument *was* the calling page's address. Any site could invoke this
/// command with an arbitrary `url` naming a page it never visited (a bank's
/// account page, say) and have its own chosen `text` stored and later
/// resurfaced, under that URL and title, when the user searched history —
/// cross-origin poisoning of a store the UI presents as a record of the
/// user's own past pages. Re-deriving the URL from the tab's own current
/// address closes that: a page can now only ever index the page it actually
/// is.
#[tauri::command]
pub fn index_page_text(
    app: AppHandle,
    webview: Webview,
    title: String,
    text: String,
) -> Result<(), String> {
    if !app.state::<SettingsState>().settings.lock().index_page_text {
        return Ok(());
    }
    let tab_id = crate::suspension::tab_id_from_label(&webview)?;
    let tab = app
        .state::<BrowserState>()
        .tabs
        .lock()
        .iter()
        .find(|t| t.id == tab_id)
        .map(|t| (t.url.clone(), t.incognito));
    let Some((url, incognito)) = tab else {
        return Ok(());
    };
    if incognito {
        return Ok(());
    }
    if !crate::url_policy::is_web_content(&url) {
        return Ok(());
    }
    app.state::<PageIndexState>()
        .record(url, clamp_title(title), text);
    Ok(())
}

/// Cuts `title` to `MAX_TITLE_CHARS` bytes without splitting a multi-byte
/// character — `String::truncate` panics if the cut point isn't a char
/// boundary, and page titles are attacker-controlled Unicode.
fn clamp_title(mut title: String) -> String {
    if title.len() > MAX_TITLE_CHARS {
        let mut end = MAX_TITLE_CHARS;
        while !title.is_char_boundary(end) {
            end -= 1;
        }
        title.truncate(end);
    }
    title
}

/// Searches the stored page text. Blocking-safe: a scan of the whole index
/// is a few megabytes of string comparison, which is fast but not free, and
/// this is called on every keystroke in the History page's search box.
#[tauri::command]
pub async fn search_page_text(app: AppHandle, query: String, limit: usize) -> Vec<PageTextHit> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<PageIndexState>().search(&query, limit.min(200))
    })
    .await
    .unwrap_or_default()
}

/// Empties the index without touching history — the escape hatch for someone
/// who turned the setting on, thought better of it, and wants what was
/// already captured gone.
#[tauri::command]
pub fn clear_page_text_index(app: AppHandle) {
    app.state::<PageIndexState>().clear();
}
