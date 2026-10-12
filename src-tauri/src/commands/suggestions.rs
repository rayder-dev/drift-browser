use std::sync::OnceLock;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::bookmarks::storage::{Bookmark, BookmarksState};
use crate::history::storage::{HistoryEntry, HistoryState};

const SEARCH_LIMIT: usize = 5;

/// How many rows the dropdown shows before it scrolls (`VISIBLE_ROWS` in
/// SuggestionsPanel.tsx). The list is shaped so those first rows are useful.
const VISIBLE_ROWS: usize = 5;
/// Pages from history and bookmarks offered next to live search suggestions.
/// It was eight of each, listed before the search suggestions, so the web
/// searches -- the rows that find something new -- came sixteenth and later,
/// below the fold of a dropdown that shows five.
const HISTORY_WITH_SEARCH: usize = 2;
const BOOKMARKS_WITH_SEARCH: usize = 1;
const SEARCH_TIMEOUT: Duration = Duration::from_millis(1500);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SuggestionsResult {
    pub history: Vec<HistoryEntry>,
    pub bookmarks: Vec<Bookmark>,
    pub search: Vec<String>,
}

/// Fetches from the configured search engine's public suggest endpoint (no
/// API key needed — these are the same ones Firefox uses). Never allowed to
/// fail the whole command — a timeout or network error just means an empty
/// `search` list, since history/bookmark suggestions must still show up
/// while offline. Built once and reused for every suggestion request.
/// Previously a fresh
/// `Client` was constructed per call — i.e. per debounced keystroke — which
/// rebuilt the TLS configuration and threw away the connection pool each
/// time, forcing a brand-new TCP+TLS handshake for every lookup. Reusing
/// one client keeps the connection to the suggest endpoint alive across
/// keystrokes, which is both markedly faster and much cheaper on battery.
static SUGGEST_CLIENT: OnceLock<Option<reqwest::Client>> = OnceLock::new();

fn suggest_client() -> Option<&'static reqwest::Client> {
    SUGGEST_CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .timeout(SEARCH_TIMEOUT)
                .build()
                .ok()
        })
        .as_ref()
}

/// Suggest endpoint for the engine the user actually picked (ids match
/// `src/lib/searchEngine.ts`).
///
/// This used to be hard-wired to Google's endpoint no matter what was
/// selected, which meant picking DuckDuckGo moved only the *search* while
/// every keystroke in the address bar still went to Google — the opposite
/// of what choosing that engine is for.
///
/// `None` means "no remote lookup at all": that's the answer for a custom
/// engine, whose suggest endpoint (if it even has one) can't be derived
/// from a search-URL template. Falling back to Google there would send
/// typing to a third party the user deliberately did not choose.
fn suggest_url(engine: &str, query: &str) -> Option<String> {
    let q = urlencoding_encode(query);
    match engine {
        "google" => Some(format!(
            "https://suggestqueries.google.com/complete/search?client=firefox&q={q}"
        )),
        "duckduckgo" => Some(format!("https://duckduckgo.com/ac/?type=list&q={q}")),
        "bing" => Some(format!("https://api.bing.com/osjson.aspx?query={q}")),
        // Answers in the OpenSearch shape (`["query", ["a", "b"]]`).
        "yandex" => Some(format!("https://suggest.yandex.ru/suggest-ff.cgi?part={q}")),
        _ => None,
    }
}

/// Pulls the suggestion strings out of either shape these endpoints answer
/// with: the OpenSearch/Firefox array (`["query", ["a", "b"]]`, used by
/// Google and Bing) or DuckDuckGo's array of objects
/// (`[{"phrase": "a"}, …]`). Written to accept both rather than branching on
/// the engine again, so a wrong guess about which returns which degrades to
/// an empty list instead of a panic.
fn parse_suggestions(body: &serde_json::Value) -> Vec<String> {
    if let Some(list) = body.get(1).and_then(|v| v.as_array()) {
        return list
            .iter()
            .filter_map(|v| v.as_str().map(str::to_string))
            .take(SEARCH_LIMIT)
            .collect();
    }
    body.as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|v| {
                    v.get("phrase")
                        .or_else(|| v.get("suggestion"))
                        .and_then(|p| p.as_str())
                        .map(str::to_string)
                })
                .take(SEARCH_LIMIT)
                .collect()
        })
        .unwrap_or_default()
}

async fn fetch_search_suggestions(query: &str, engine: &str) -> Vec<String> {
    if query.trim().is_empty() {
        return Vec::new();
    }
    let Some(client) = suggest_client() else {
        return Vec::new();
    };
    let Some(url) = suggest_url(engine, query) else {
        return Vec::new();
    };
    let Ok(response) = client.get(&url).send().await else {
        return Vec::new();
    };
    let Ok(text) = response.text().await else {
        return Vec::new();
    };
    let Ok(body) = serde_json::from_str::<serde_json::Value>(&text) else {
        return Vec::new();
    };
    parse_suggestions(&body)
}

/// Whether `query` is a web address rather than words to search for: no
/// spaces, and either a scheme or a path. Such text names a page the person is
/// on or going to, and is not sent to a search engine.
fn looks_like_address(query: &str) -> bool {
    let q = query.trim();
    !q.is_empty() && !q.chars().any(char::is_whitespace) && (q.contains("://") || q.contains('/'))
}

pub(crate) fn urlencoding_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*byte as char);
            }
            _ => {
                const HEX: &[u8; 16] = b"0123456789ABCDEF";
                out.push('%');
                out.push(HEX[(byte >> 4) as usize] as char);
                out.push(HEX[(byte & 0x0F) as usize] as char);
            }
        }
    }
    out
}

/// `tab_id` names the tab the address bar belongs to. It exists only so the
/// incognito check below can be made against `BrowserState` rather than
/// against a flag the caller asserts — the tab list is the one place that
/// knows, and it's already here.
#[tauri::command]
pub async fn get_suggestions(
    app: AppHandle,
    query: String,
    tab_id: Option<String>,
) -> Result<SuggestionsResult, String> {
    let incognito = tab_id.is_some_and(|id| {
        app.state::<crate::state::browser_state::BrowserState>()
            .tabs
            .lock()
            .iter()
            .any(|t| t.id == id && t.incognito)
    });
    let (remote_allowed, engine) = {
        let settings_state = app.state::<crate::settings::storage::SettingsState>();
        let settings = settings_state.settings.lock();
        (
            // Not for an address. Focusing the box asks for suggestions for
            // what is in it, which is the page's own URL -- path, query and
            // all -- and that went to the search provider on every click.
            !incognito && settings.search_suggestions_enabled && !looks_like_address(&query),
            settings.search_engine.clone(),
        )
    };
    let search = if remote_allowed && !query.trim().is_empty() {
        fetch_search_suggestions(&query, &engine).await
    } else {
        Vec::new()
    };

    // A private tab is offered nothing from the person's history or
    // bookmarks: those are the ordinary session's, and mixing them into a
    // private one shows the very pages the mode exists to keep apart.
    if incognito {
        return Ok(SuggestionsResult {
            history: Vec::new(),
            bookmarks: Vec::new(),
            search,
        });
    }

    // With search suggestions to show, a couple of known pages go first and
    // the searches fill the rest of the visible rows; without them (offline,
    // incognito, a custom engine, suggestions off, nothing typed) the known
    // pages get the whole list.
    let (history_limit, bookmark_limit) = if search.is_empty() {
        (VISIBLE_ROWS + 3, if query.trim().is_empty() { 0 } else { 3 })
    } else {
        (HISTORY_WITH_SEARCH, BOOKMARKS_WITH_SEARCH)
    };

    // History keeps one entry per visit, so a page opened three times was
    // offered three times. One row per address.
    let mut seen = std::collections::HashSet::new();
    let history: Vec<HistoryEntry> = app
        .state::<HistoryState>()
        .recent(Some(&query), history_limit * 20)
        .into_iter()
        .filter(|h| seen.insert(h.url.clone()))
        .take(history_limit)
        .collect();
    let locked = !app
        .state::<crate::bookmarks::lock::HiddenLockState>()
        .is_open();
    // Nor a bookmark for a page the history rows above already offer.
    let bookmarks: Vec<_> = app
        .state::<BookmarksState>()
        .search(&query, bookmark_limit + history.len())
        .into_iter()
        .filter(|b| !(locked && b.hidden))
        .filter(|b| !seen.contains(&b.url))
        .take(bookmark_limit)
        .collect();

    Ok(SuggestionsResult {
        history,
        bookmarks,
        search,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_engine_is_asked_for_its_own_suggestions() {
        assert!(suggest_url("google", "rust")
            .unwrap()
            .contains("google.com"));
        assert!(suggest_url("duckduckgo", "rust")
            .unwrap()
            .contains("duckduckgo.com"));
        assert!(suggest_url("bing", "rust").unwrap().contains("bing.com"));
        assert!(suggest_url("google", "a b&c=d")
            .unwrap()
            .ends_with("q=a%20b%26c%3Dd"));
    }

    /// A custom engine must not silently fall back to Google's endpoint —
    /// that would send typing to a provider the user did not choose.
    #[test]
    fn an_address_is_not_sent_to_the_search_engine_but_words_are() {
        assert!(looks_like_address("https://bank.example/account?id=7"));
        assert!(looks_like_address("example.com/path"));
        assert!(looks_like_address("http://a.test"));
        assert!(!looks_like_address("rust"));
        assert!(!looks_like_address("rust book"));
        assert!(!looks_like_address("what is 1/2 of 10"));
        assert!(!looks_like_address(""));
        assert!(!looks_like_address("   "));
    }

    #[test]
    fn a_custom_engine_makes_no_remote_lookup() {
        assert!(suggest_url("custom", "rust").is_none());
        assert!(suggest_url("", "rust").is_none());
    }

    #[test]
    fn reads_the_opensearch_array_shape() {
        let body = serde_json::json!(["ru", ["rust", "rust book", "rustup"]]);
        assert_eq!(
            parse_suggestions(&body),
            vec!["rust", "rust book", "rustup"]
        );
    }

    #[test]
    fn reads_the_object_list_shape() {
        let body = serde_json::json!([{ "phrase": "rust" }, { "phrase": "rust book" }]);
        assert_eq!(parse_suggestions(&body), vec!["rust", "rust book"]);
    }

    #[test]
    fn an_unexpected_body_yields_no_suggestions() {
        assert!(parse_suggestions(&serde_json::json!({ "error": "nope" })).is_empty());
        assert!(parse_suggestions(&serde_json::json!("plain string")).is_empty());
    }
}
