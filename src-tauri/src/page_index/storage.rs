use parking_lot::Mutex;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

/// Characters of a page kept. See the module note on why this is bounded and
/// what it costs.
const MAX_TEXT_CHARS: usize = 8000;

/// Pages kept, oldest evicted first.
pub const MAX_PAGES: usize = 1500;

/// Characters of context returned either side of a hit.
const SNIPPET_RADIUS: usize = 70;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexedPage {
    pub url: String,
    pub title: String,
    pub text: String,
    pub indexed_at: i64,
}

/// One search hit, as the History page shows it.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageTextHit {
    pub url: String,
    pub title: String,
    /// Context around the match, with an ellipsis on whichever side was cut.
    pub snippet: String,
    pub indexed_at: i64,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// A window of text around a match, cut at character boundaries.
///
/// Byte slicing is not an option: the text is arbitrary web content, and
/// slicing mid-codepoint panics. Everything here counts characters and maps
/// back to byte offsets through the iterator, which costs a scan of a string
/// that is at most `MAX_TEXT_CHARS` long.
pub fn snippet_around(text: &str, match_start_char: usize, match_len_chars: usize) -> String {
    let total_chars = text.chars().count();
    let start = match_start_char.saturating_sub(SNIPPET_RADIUS);
    let end = (match_start_char + match_len_chars + SNIPPET_RADIUS).min(total_chars);

    let body: String = text
        .chars()
        .skip(start)
        .take(end.saturating_sub(start))
        .collect();

    let mut out = String::new();
    if start > 0 {
        out.push_str("… ");
    }
    out.push_str(body.trim());
    if end < total_chars {
        out.push_str(" …");
    }
    out
}

/// Case-insensitive substring match, as `(start, length)` in *characters of
/// the original text*.
///
/// Lowercasing can change a string's length (`İ` becomes two characters), so a
/// position found in a lowercased copy is not a position in the original: the
/// snippet cut around it drifted by one character for every such letter
/// before the match. Each character is lowercased on its own and remembers
/// which original character it came from, so the match is reported against
/// the text the snippet is cut from, and its length covers the original
/// characters it actually spans.
fn find_ci(haystack: &str, needle: &str) -> Option<(usize, usize)> {
    let lower = |text: &str| -> (Vec<char>, Vec<usize>) {
        let mut chars = Vec::new();
        let mut origin = Vec::new();
        for (i, c) in text.chars().enumerate() {
            for l in c.to_lowercase() {
                chars.push(l);
                origin.push(i);
            }
        }
        (chars, origin)
    };
    let (needle, _) = lower(needle);
    if needle.is_empty() {
        return None;
    }
    let (hay, origin) = lower(haystack);
    if needle.len() > hay.len() {
        return None;
    }
    let at = (0..=hay.len() - needle.len()).find(|&i| hay[i..i + needle.len()] == needle[..])?;
    let start = origin[at];
    let last = origin[at + needle.len() - 1];
    Some((start, last - start + 1))
}

pub struct PageIndexState {
    pages: Mutex<Vec<IndexedPage>>,
    file_path: PathBuf,
}

impl PageIndexState {
    pub fn load(data_dir: PathBuf) -> Self {
        let file_path = data_dir.join("page_index.json");
        let pages = crate::atomic_file::read_json_or_default(&file_path);
        PageIndexState {
            pages: Mutex::new(pages),
            file_path,
        }
    }

    /// Deferred rather than written straight through: this fires on every
    /// page load, the file is megabytes, and nothing depends on it being on
    /// disk before the next navigation. `atomic_file`'s persister coalesces
    /// the writes and flushes at exit.
    fn save(&self, pages: &[IndexedPage]) {
        crate::atomic_file::write_json_deferred(&self.file_path, &pages);
    }

    /// Records one page, replacing any previous capture of the same URL —
    /// the newest visit is the one whose text is current, and keeping both
    /// would fill the index with copies of pages that are merely revisited
    /// often.
    pub fn record(&self, url: String, title: String, text: String) {
        let text: String = text.chars().take(MAX_TEXT_CHARS).collect();
        if text.trim().is_empty() {
            return;
        }
        let mut pages = self.pages.lock();
        pages.retain(|p| p.url != url);
        pages.push(IndexedPage {
            url,
            title,
            text,
            indexed_at: now_ms(),
        });
        if pages.len() > MAX_PAGES {
            let excess = pages.len() - MAX_PAGES;
            pages.drain(0..excess);
        }
        self.save(&pages);
    }

    /// Most recently indexed first — a phrase remembered from this week is
    /// far likelier to be wanted than the same phrase from a year ago.
    pub fn search(&self, query: &str, limit: usize) -> Vec<PageTextHit> {
        let needle = query.trim();
        if needle.is_empty() {
            return Vec::new();
        }
        let pages = self.pages.lock();
        let mut hits: Vec<PageTextHit> = pages
            .iter()
            .rev()
            .filter_map(|page| {
                let (at, len) = find_ci(&page.text, needle)?;
                Some(PageTextHit {
                    url: page.url.clone(),
                    title: page.title.clone(),
                    snippet: snippet_around(&page.text, at, len),
                    indexed_at: page.indexed_at,
                })
            })
            .take(limit)
            .collect();
        hits.truncate(limit);
        hits
    }

    /// Emptied whenever history is cleared, and on its own from settings.
    /// A cleared history that left the text of every page behind would be a
    /// worse lie than not offering the feature.
    pub fn clear(&self) {
        let mut pages = self.pages.lock();
        pages.clear();
        crate::atomic_file::write_json_atomic(&self.file_path, &*pages);
    }

    /// Keeps only the captures of pages in `urls` -- what is left of history
    /// after a partial sweep (see `security::cleanup`).
    pub fn retain_urls(&self, urls: &std::collections::HashSet<String>) {
        let mut pages = self.pages.lock();
        let before = pages.len();
        pages.retain(|p| urls.contains(&p.url));
        if pages.len() != before {
            crate::atomic_file::write_json_atomic(&self.file_path, &*pages);
        }
    }

    /// Drops every capture made at or after `since_ms` — the counterpart to
    /// clearing the last hour/day/week of history from Settings.
    pub fn clear_since(&self, since_ms: i64) {
        let mut pages = self.pages.lock();
        let before = pages.len();
        pages.retain(|p| p.indexed_at < since_ms);
        if pages.len() != before {
            crate::atomic_file::write_json_atomic(&self.file_path, &*pages);
        }
    }

    /// Drops the captures for one URL — the counterpart to removing a single
    /// page from history.
    pub fn remove_url(&self, url: &str) {
        let mut pages = self.pages.lock();
        let before = pages.len();
        pages.retain(|p| p.url != url);
        if pages.len() != before {
            crate::atomic_file::write_json_atomic(&self.file_path, &*pages);
        }
    }

    /// Only the tests ask; the running browser never needs a count.
    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.pages.lock().len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state() -> PageIndexState {
        PageIndexState {
            pages: Mutex::new(Vec::new()),
            file_path: std::env::temp_dir().join("drift-test-page-index-unused.json"),
        }
    }

    /// `İ` lowercases to two characters. A position taken from a lowercased
    /// copy drifted one character per such letter, so the snippet started
    /// (and ended) too late.
    #[test]
    fn a_match_is_located_in_the_original_text_even_when_lowercasing_grows_it() {
        let text = "İİİ then the needle word";
        let (at, len) = find_ci(text, "NEEDLE").expect("found");
        let found: String = text.chars().skip(at).take(len).collect();
        assert_eq!(found, "needle");
        assert_eq!(find_ci("abc", "zzz"), None);
        assert_eq!(find_ci("abc", ""), None);
    }

    #[test]
    fn a_match_that_covers_an_expanding_letter_spans_it_whole() {
        let text = "xİy";
        // Matching the lowercase expansion `i̇` (i + combining dot) takes the
        // single original character.
        let (at, len) = find_ci(text, "i\u{307}").expect("found");
        assert_eq!((at, len), (1, 1));
    }

    #[test]
    fn the_snippet_after_such_letters_still_contains_the_match() {
        let index = state();
        let filler = "İ".repeat(120);
        index.record(
            "https://example.com/i".into(),
            "t".into(),
            format!("{filler} the needle is here and then some more text follows"),
        );
        let hits = index.search("needle", 10);
        assert_eq!(hits.len(), 1);
        assert!(hits[0].snippet.contains("needle"), "{}", hits[0].snippet);
    }

    #[test]
    fn a_page_is_found_by_a_phrase_from_its_body() {
        let index = state();
        index.record(
            "https://example.com/a".into(),
            "Some title".into(),
            "A long discussion of tombstones in distributed systems.".into(),
        );

        let hits = index.search("tombstones", 10);

        assert_eq!(hits.len(), 1);
        assert!(hits[0].snippet.contains("tombstones"));
    }

    #[test]
    fn searching_is_case_insensitive() {
        let index = state();
        index.record(
            "https://example.com/a".into(),
            String::new(),
            "Tombstones".into(),
        );

        assert_eq!(index.search("TOMBSTONES", 10).len(), 1);
    }

    #[test]
    fn revisiting_a_page_replaces_its_text_rather_than_adding_a_copy() {
        let index = state();
        let url = "https://example.com/a".to_string();
        index.record(url.clone(), "First".into(), "the original wording".into());
        index.record(url, "Second".into(), "the revised wording".into());

        assert_eq!(index.len(), 1);
        assert!(index.search("original", 10).is_empty());
        assert_eq!(index.search("revised", 10).len(), 1);
    }

    #[test]
    fn the_index_is_bounded_and_drops_the_oldest_first() {
        let index = state();
        for i in 0..(MAX_PAGES + 5) {
            index.record(
                format!("https://example.com/{i}"),
                String::new(),
                format!("page {i}"),
            );
        }

        assert_eq!(index.len(), MAX_PAGES);
        assert!(index.search("page 0 ", 10).is_empty());
    }

    #[test]
    fn a_page_of_text_is_truncated_rather_than_stored_whole() {
        let index = state();
        let huge = "x".repeat(MAX_TEXT_CHARS * 3);
        index.record("https://example.com/a".into(), String::new(), huge);

        assert_eq!(index.pages.lock()[0].text.chars().count(), MAX_TEXT_CHARS);
    }

    #[test]
    fn clearing_history_leaves_nothing_behind() {
        let index = state();
        index.record(
            "https://example.com/a".into(),
            String::new(),
            "secret".into(),
        );

        index.clear();

        assert!(index.search("secret", 10).is_empty());
        assert_eq!(index.len(), 0);
    }

    #[test]
    fn forgetting_one_page_forgets_its_text_too() {
        let index = state();
        index.record(
            "https://example.com/a".into(),
            String::new(),
            "secret".into(),
        );
        index.record("https://example.com/b".into(), String::new(), "kept".into());

        index.remove_url("https://example.com/a");

        assert!(index.search("secret", 10).is_empty());
        assert_eq!(index.search("kept", 10).len(), 1);
    }

    #[test]
    fn the_most_recently_indexed_page_is_offered_first() {
        let index = state();
        index.record(
            "https://example.com/old".into(),
            String::new(),
            "shared word".into(),
        );
        index.record(
            "https://example.com/new".into(),
            String::new(),
            "shared word".into(),
        );

        let hits = index.search("shared", 10);

        assert_eq!(hits[0].url, "https://example.com/new");
    }

    #[test]
    fn non_ascii_text_does_not_panic_and_is_found() {
        let index = state();
        index.record(
            "https://example.com/a".into(),
            String::new(),
            "Синхронизация между устройствами – это сложно".into(),
        );

        let hits = index.search("устройствами", 10);

        assert_eq!(hits.len(), 1);
        assert!(hits[0].snippet.contains("устройствами"));
    }

    #[test]
    fn a_snippet_marks_only_the_side_it_actually_cut() {
        let long: String = "word ".repeat(100);

        let from_start = snippet_around(&long, 0, 4);
        assert!(!from_start.starts_with('…'));
        assert!(from_start.ends_with('…'));
    }

    #[test]
    fn an_empty_query_matches_nothing_rather_than_everything() {
        let index = state();
        index.record(
            "https://example.com/a".into(),
            String::new(),
            "anything".into(),
        );

        assert!(index.search("   ", 10).is_empty());
    }
}
