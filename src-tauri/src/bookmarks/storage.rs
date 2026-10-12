use parking_lot::Mutex;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark {
    pub id: String,
    pub url: String,
    pub title: String,
    pub created_at: i64,
    /// Kept off the bookmarks bar, and nowhere else. The bookmark is
    /// otherwise entirely normal: it stays in the manager, in search
    /// suggestions, and in an export, and the address-bar star still shows
    /// the page as bookmarked. Only the bar filters on this.
    ///
    /// Defaulted rather than required so a profile written before this
    /// existed still loads — every bookmark in it is simply visible.
    #[serde(default)]
    pub hidden: bool,
    /// The user-made folder this bookmark was filed into, by id (see
    /// `bookmarks::folders`). `None` — the default, and the state of every
    /// bookmark until someone files it — means unfiled: those keep being
    /// grouped by the site they point at, which is what the bar and the
    /// manager did before folders existed.
    ///
    /// An id rather than a name, so renaming a folder doesn't have to touch
    /// every bookmark in it (and two folders may share a name without
    /// merging).
    #[serde(default)]
    pub folder_id: Option<String>,
    /// When this bookmark was last changed — filed into a folder, hidden,
    /// unhidden. Exists for `crate::sync`, which has to decide which of two
    /// divergent copies of the same bookmark is the current one, and cannot
    /// do that from `created_at` (identical on both) alone.
    ///
    /// `None` for bookmarks written before this field existed. Sync reads it
    /// through `changed_at`, which falls back to `created_at` — an old
    /// bookmark then behaves as one that has never been edited, which is
    /// exactly what it is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<i64>,
}

impl Bookmark {
    /// The instant used to order two copies of this bookmark against each
    /// other. See `updated_at` for why the fallback is what it is.
    pub fn changed_at(&self) -> i64 {
        self.updated_at.unwrap_or(self.created_at)
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Monotonic within the process, so an id is never reused.
///
/// The suffix used to be `bookmarks.len()`, which is not monotonic: add two
/// bookmarks, remove one, add another inside the same millisecond and the
/// new entry gets an id that already exists. Ids are React keys on the
/// bookmarks page and the bar, where duplicates make rows render and update
/// wrongly. A counter can only ever move forward, and the millisecond
/// prefix keeps ids distinct across restarts.
static NEXT_SUFFIX: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn next_id() -> String {
    let suffix = NEXT_SUFFIX.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    format!("{}-{}", now_ms(), suffix)
}

/// Query parameters that change while the page stays the same.
///
/// Must stay in step with `VOLATILE_PARAMS` in `src/lib/bookmarkUrl.ts`,
/// which the address-bar star uses to decide whether to light up.
const VOLATILE_PARAMS: &[&str] = &[
    "index",
    "start_radio",
    "rv",
    "pp",
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_term",
    "utm_content",
    "gclid",
    "fbclid",
    "yclid",
    "igshid",
    "mc_cid",
    "mc_eid",
    "si",
    "feature",
    "ab_channel",
];

/// The form two bookmark URLs are compared in — never stored; a bookmark
/// keeps the URL that was actually saved.
///
/// Deliberately conservative: an unknown parameter is assumed to matter,
/// since dropping one that identifies the page would make two genuinely
/// different pages collide, which is worse than a duplicate.
pub fn canonical_url(url: &str) -> String {
    let Ok(mut parsed) = tauri::Url::parse(url) else {
        return url.trim().to_string();
    };
    parsed.set_fragment(None);

    let kept: Vec<(String, String)> = parsed
        .query_pairs()
        .filter(|(key, _)| !VOLATILE_PARAMS.contains(&key.to_lowercase().as_str()))
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect();
    if kept.is_empty() {
        parsed.set_query(None);
    } else {
        let mut serializer = parsed.query_pairs_mut();
        serializer.clear();
        for (key, value) in &kept {
            serializer.append_pair(key, value);
        }
        drop(serializer);
    }

    let mut out = parsed.to_string();
    if parsed.path() == "/" && parsed.query().is_none() {
        out = out.trim_end_matches('/').to_string();
    }
    out
}

pub struct BookmarksState {
    pub bookmarks: Mutex<Vec<Bookmark>>,
    file_path: PathBuf,
}

impl BookmarksState {
    pub fn load(data_dir: PathBuf) -> Self {
        let file_path = data_dir.join("bookmarks.json");
        let bookmarks = crate::atomic_file::read_json_or_default(&file_path);
        BookmarksState {
            bookmarks: Mutex::new(bookmarks),
            file_path,
        }
    }

    fn save(&self, bookmarks: &[Bookmark]) {
        crate::atomic_file::write_json_atomic(&self.file_path, &bookmarks);
    }

    pub fn list(&self) -> Vec<Bookmark> {
        self.bookmarks.lock().clone()
    }

    /// Replaces the whole list with a merged view of it — see `crate::sync`.
    /// Wholesale, because a merge removes as well as adds: a bookmark
    /// deleted on another device has to go here too.
    pub fn replace_all(&self, merged: Vec<Bookmark>) {
        let mut bookmarks = self.bookmarks.lock();
        *bookmarks = merged;
        self.save(&bookmarks);
    }

    /// `add` for a whole import at once, returning how many were new. One pass
    /// over the existing list, one write: calling `add` per entry re-parsed
    /// every saved address and rewrote the file each time, which for a few
    /// thousand imported bookmarks was quadratic work and thousands of writes.
    pub fn add_many(&self, items: impl IntoIterator<Item = (String, String)>) -> usize {
        let mut bookmarks = self.bookmarks.lock();
        let mut known: std::collections::HashSet<String> =
            bookmarks.iter().map(|b| canonical_url(&b.url)).collect();
        let mut added = 0;
        for (url, title) in items {
            if !known.insert(canonical_url(&url)) {
                continue;
            }
            bookmarks.push(Bookmark {
                id: next_id(),
                url,
                title,
                created_at: now_ms(),
                hidden: false,
                folder_id: None,
                updated_at: Some(now_ms()),
            });
            added += 1;
        }
        if added > 0 {
            self.save(&bookmarks);
        }
        added
    }

    /// No-op (returns the existing entry) if `url` is already bookmarked —
    /// the star toggle in the address bar treats "bookmark" as idempotent.
    ///
    /// "Already bookmarked" is decided on the canonical form (see
    /// `canonical_url`), so a page whose URL has picked up a playlist
    /// position or a tracking tag since it was saved doesn't get filed a
    /// second time.
    pub fn add(&self, url: String, title: String) -> Vec<Bookmark> {
        let mut bookmarks = self.bookmarks.lock();
        let key = canonical_url(&url);
        if !bookmarks.iter().any(|b| canonical_url(&b.url) == key) {
            bookmarks.push(Bookmark {
                id: next_id(),
                url,
                title,
                created_at: now_ms(),
                hidden: false,
                folder_id: None,
                updated_at: Some(now_ms()),
            });
            self.save(&bookmarks);
        }
        bookmarks.clone()
    }

    /// Same canonical comparison as `add`: the star sends the URL it has,
    /// which may differ from the saved one in a parameter that doesn't
    /// change which page it is.
    /// Hides (or un-hides) bookmarks from the bar, matched the same
    /// canonical way `remove_by_url` matches — the bar hands back the URLs it
    /// is displaying, which may carry tracking parameters the stored copy
    /// doesn't.
    ///
    /// Takes a list rather than one URL because the bar's chips are per
    /// *site*: hiding the YouTube chip hides the ten bookmarks behind it, and
    /// ten round trips would each rewrite the file and fire their own change
    /// event.
    pub fn set_hidden(&self, urls: &[String], hidden: bool) -> Vec<Bookmark> {
        let mut bookmarks = self.bookmarks.lock();
        let keys: Vec<String> = urls.iter().map(|u| canonical_url(u)).collect();
        let mut changed = false;
        for bookmark in bookmarks.iter_mut() {
            if bookmark.hidden != hidden && keys.contains(&canonical_url(&bookmark.url)) {
                bookmark.hidden = hidden;
                bookmark.updated_at = Some(now_ms());
                changed = true;
            }
        }
        if changed {
            self.save(&bookmarks);
        }
        bookmarks.clone()
    }

    /// Renames the bookmark for `url`, matched the same canonical way as
    /// `remove_by_url`. The address, folder and hidden state stay as they are.
    ///
    /// A blank name is not a rename: it would leave a chip with no label on
    /// the bar, so it is ignored and the old name stands.
    pub fn rename_by_url(&self, url: &str, title: &str) -> Vec<Bookmark> {
        let mut bookmarks = self.bookmarks.lock();
        let title = title.trim();
        if !title.is_empty() {
            let key = canonical_url(url);
            let mut changed = false;
            for bookmark in bookmarks.iter_mut() {
                if canonical_url(&bookmark.url) == key && bookmark.title != title {
                    bookmark.title = title.to_string();
                    bookmark.updated_at = Some(now_ms());
                    changed = true;
                }
            }
            if changed {
                self.save(&bookmarks);
            }
        }
        bookmarks.clone()
    }

    pub fn remove_by_url(&self, url: &str) -> Vec<Bookmark> {
        let mut bookmarks = self.bookmarks.lock();
        let key = canonical_url(url);
        bookmarks.retain(|b| canonical_url(&b.url) != key);
        self.save(&bookmarks);
        bookmarks.clone()
    }

    /// Files bookmarks into a folder, or out of every folder (`None`).
    ///
    /// Takes a list for the same reason `set_hidden` does: a whole site's
    /// worth is filed at once from the manager, and one call per bookmark
    /// would rewrite the file and fire a change event for each.
    pub fn set_folder(&self, urls: &[String], folder_id: Option<&str>) -> Vec<Bookmark> {
        let mut bookmarks = self.bookmarks.lock();
        let keys: Vec<String> = urls.iter().map(|u| canonical_url(u)).collect();
        let mut changed = false;
        for bookmark in bookmarks.iter_mut() {
            if keys.contains(&canonical_url(&bookmark.url))
                && bookmark.folder_id.as_deref() != folder_id
            {
                bookmark.folder_id = folder_id.map(str::to_string);
                bookmark.updated_at = Some(now_ms());
                changed = true;
            }
        }
        if changed {
            self.save(&bookmarks);
        }
        bookmarks.clone()
    }

    /// Empties a folder without deleting anything in it — what happens to
    /// the bookmarks when the folder itself is deleted. They go back to
    /// being unfiled, i.e. grouped by site again.
    pub fn clear_folder(&self, folder_id: &str) -> Vec<Bookmark> {
        let mut bookmarks = self.bookmarks.lock();
        let mut changed = false;
        for bookmark in bookmarks.iter_mut() {
            if bookmark.folder_id.as_deref() == Some(folder_id) {
                bookmark.folder_id = None;
                bookmark.updated_at = Some(now_ms());
                changed = true;
            }
        }
        if changed {
            self.save(&bookmarks);
        }
        bookmarks.clone()
    }

    /// Deletes several at once, matched the same canonical way as
    /// `remove_by_url`. One call rather than one per URL: deleting a site's
    /// worth of bookmarks would otherwise rewrite the file and broadcast a
    /// change event once per entry, and a list that re-renders under the
    /// pointer between deletions is how the wrong row gets clicked.
    pub fn remove_by_urls(&self, urls: &[String]) -> Vec<Bookmark> {
        let mut bookmarks = self.bookmarks.lock();
        let keys: Vec<String> = urls.iter().map(|u| canonical_url(u)).collect();
        let before = bookmarks.len();
        bookmarks.retain(|b| !keys.contains(&canonical_url(&b.url)));
        if bookmarks.len() != before {
            self.save(&bookmarks);
        }
        bookmarks.clone()
    }

    /// Bookmarks whose URL or title contains `query` (case-insensitive),
    /// most-recently-created first — mirrors `HistoryState::recent`'s filter
    /// shape, used by the address bar's suggestion dropdown.
    pub fn search(&self, query: &str, limit: usize) -> Vec<Bookmark> {
        let bookmarks = self.bookmarks.lock();
        let needle = query.to_lowercase();
        let mut matches: Vec<Bookmark> = bookmarks
            .iter()
            .filter(|b| {
                needle.is_empty()
                    || crate::text::contains_ignore_case(&b.url, &needle)
                    || crate::text::contains_ignore_case(&b.title, &needle)
            })
            .cloned()
            .collect();
        matches.sort_by_key(|b| std::cmp::Reverse(b.created_at));
        matches.truncate(limit);
        matches
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The reported bug: a video bookmarked from a playlist stopped counting
    /// as bookmarked as soon as the playlist position changed, so the star
    /// went dark and clicking it filed a duplicate.
    #[test]
    fn a_playlist_position_does_not_make_a_new_bookmark() {
        assert_eq!(
            canonical_url("https://www.youtube.com/watch?v=fWNaR-rxAic&list=RD1&index=8"),
            canonical_url("https://www.youtube.com/watch?v=fWNaR-rxAic&list=RD1&index=9"),
        );
    }

    #[test]
    fn tracking_tags_are_ignored() {
        assert_eq!(
            canonical_url("https://example.com/post"),
            canonical_url("https://example.com/post?utm_source=x&fbclid=y"),
        );
    }

    #[test]
    fn fragments_and_a_bare_trailing_slash_are_ignored() {
        assert_eq!(
            canonical_url("https://example.com/a"),
            canonical_url("https://example.com/a#section"),
        );
        assert_eq!(
            canonical_url("https://example.com"),
            canonical_url("https://example.com/"),
        );
    }

    /// The half that matters more: two different pages must never collide.
    #[test]
    fn different_pages_stay_different() {
        assert_ne!(
            canonical_url("https://www.youtube.com/watch?v=aaa"),
            canonical_url("https://www.youtube.com/watch?v=bbb"),
        );
        assert_ne!(
            canonical_url("https://example.com/s?q=cats"),
            canonical_url("https://example.com/s?q=dogs"),
        );
        assert_ne!(
            canonical_url("http://a.test/x"),
            canonical_url("https://a.test/x"),
        );
    }

    #[test]
    fn a_bulk_add_skips_known_and_repeated_pages_and_counts_the_rest() {
        let dir = tempfile::tempdir().expect("temp dir");
        let state = BookmarksState::load(dir.path().to_path_buf());
        state.add("https://a.test/".into(), "A".into());
        let added = state.add_many([
            ("https://a.test".to_string(), "A again".to_string()),
            ("https://b.test/x?utm_source=1".to_string(), "B".to_string()),
            ("https://b.test/x".to_string(), "B twice".to_string()),
            ("https://c.test/".to_string(), "C".to_string()),
        ]);
        assert_eq!(added, 2);
        assert_eq!(state.list().len(), 3);
        // And it reached the disk in one piece.
        let reloaded = BookmarksState::load(dir.path().to_path_buf());
        assert_eq!(reloaded.list().len(), 3);
    }

    #[test]
    fn adding_the_same_page_twice_keeps_one_bookmark() {
        let dir = tempfile::tempdir().expect("temp dir");
        let state = BookmarksState::load(dir.path().to_path_buf());
        state.add(
            "https://www.youtube.com/watch?v=x&index=8".into(),
            "One".into(),
        );
        let after = state.add(
            "https://www.youtube.com/watch?v=x&index=9".into(),
            "One".into(),
        );
        assert_eq!(after.len(), 1);

        let left = state.remove_by_url("https://www.youtube.com/watch?v=x&index=12");
        assert!(left.is_empty());
    }

    #[test]
    fn renaming_changes_the_name_and_nothing_else() {
        let dir = tempfile::tempdir().expect("temp dir");
        let state = BookmarksState::load(dir.path().to_path_buf());
        state.add("https://example.com/page".into(), "Old name".into());
        state.set_hidden(&["https://example.com/page".to_string()], true);

        // Found the canonical way: a tracking tag on the address does not
        // stop the match, and surrounding spaces in the name are dropped.
        let after = state.rename_by_url("https://example.com/page?utm_source=x", "  New name  ");
        assert_eq!(after.len(), 1);
        assert_eq!(after[0].title, "New name");
        assert_eq!(after[0].url, "https://example.com/page");
        assert!(after[0].hidden, "hidden state is untouched");

        // It is saved, not only held in memory.
        let reloaded = BookmarksState::load(dir.path().to_path_buf());
        assert_eq!(reloaded.list()[0].title, "New name");
    }

    #[test]
    fn a_blank_name_is_not_a_rename() {
        let dir = tempfile::tempdir().expect("temp dir");
        let state = BookmarksState::load(dir.path().to_path_buf());
        state.add("https://example.com/page".into(), "Keep me".into());
        for blank in ["", "   ", "\t"] {
            let after = state.rename_by_url("https://example.com/page", blank);
            assert_eq!(after[0].title, "Keep me");
        }
        // And an address that is not bookmarked changes nothing.
        let after = state.rename_by_url("https://other.test/", "Whatever");
        assert_eq!(after.len(), 1);
        assert_eq!(after[0].title, "Keep me");
    }
}
