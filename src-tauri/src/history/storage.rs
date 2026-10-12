use parking_lot::Mutex;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, SyncSender};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// How long the writer waits after a change before writing the file, so a burst
/// of changes (a page load records a visit and then corrects its title, a feed
/// that keeps retitling itself) is one write rather than one per change.
///
/// History has no length limit, so the file is as long as the person's whole
/// browsing and rewriting it is no longer a negligible cost. Anything that
/// removes history skips the wait (`save_reliably`), and so does shutting down
/// (`flush`).
const WRITE_DELAY: std::time::Duration = std::time::Duration::from_millis(1500);

/// Hard cap on a stored title's length, in bytes. `document.title` has no
/// length limit of its own, and `update_last_title` is called on *every* SPA
/// title change — sites like YouTube fire it constantly (see
/// `spawn_writer`'s doc comment) — straight from whatever WebView2's
/// `DocumentTitleChanged` reports, unvalidated. A page setting its title to
/// megabytes of text would otherwise get re-serialized into the *entire*
/// history file on every such change. Titles are just for display, so a
/// truncation nobody will ever scroll far enough to notice costs nothing.
const MAX_TITLE_LEN: usize = 512;

/// Truncates `title` to `MAX_TITLE_LEN` bytes on a `char` boundary, so a
/// multi-byte UTF-8 character never gets split in half.
fn clamp_title(mut title: String) -> String {
    if title.len() > MAX_TITLE_LEN {
        let mut end = MAX_TITLE_LEN;
        while !title.is_char_boundary(end) {
            end -= 1;
        }
        title.truncate(end);
    }
    title
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub url: String,
    pub title: String,
    /// Unix epoch, milliseconds.
    pub visited_at: i64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TopSite {
    pub url: String,
    pub label: String,
    pub visit_count: u32,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub struct HistoryState {
    pub entries: Arc<Mutex<Vec<HistoryEntry>>>,
    /// Tells the writer thread that `entries` has changed — see `save`.
    writer: SyncSender<Message>,
    /// Set by `save_reliably`: the next write must not wait out `WRITE_DELAY`.
    urgent: Arc<AtomicBool>,
}

/// What the writer thread is sent: a note that the history changed (it reads
/// the history itself), or a request to say when everything noted before it has
/// been written (`flush`).
enum Message {
    Changed,
    Flush(mpsc::Sender<()>),
}

/// Writes the history file from a dedicated thread rather than inline. Two
/// problems with writing inline, both on the hot path (`record` runs in the tab
/// webview's page-load callback, on the UI thread; `update_last_title` runs on
/// every SPA title change, which sites like YouTube fire constantly):
/// * turning the whole history into JSON and writing it stalled the UI thread
///   for as long as that took, and with no limit on the history that grows
///   with it, and
/// * it happened while the `entries` mutex was still held, so every
///   concurrent reader (suggestions, the history page, top sites) blocked
///   on disk I/O too.
///
/// So the callers only say that something changed, and the writer does the
/// rest: it waits `WRITE_DELAY` so a burst of changes is one write, then takes
/// a copy of the history under the lock (a copy, so the lock is not held across
/// the serialising or the disk) and writes that.
///
/// The writer holds the `entries` lock briefly itself, so nothing that holds
/// that lock may wait for the writer: the channel is only ever `try_send`-ed
/// to, and a note dropped because the channel is full costs nothing, since the
/// notes already waiting in it make the writer write.
fn spawn_writer(
    file_path: PathBuf,
    entries: Arc<Mutex<Vec<HistoryEntry>>>,
    urgent: Arc<AtomicBool>,
) -> SyncSender<Message> {
    let (tx, rx) = mpsc::sync_channel::<Message>(4);
    std::thread::spawn(move || {
        // When the oldest change not yet written was made. The delay runs from
        // there, not from the latest change: a page that retitles itself every
        // second would otherwise keep pushing the write back for ever.
        let mut dirty_since: Option<std::time::Instant> = None;
        loop {
            // Nothing to write: wait for news. Something to write: wait only
            // out what is left of the delay, or until told to hurry.
            let first = match dirty_since {
                Some(since) => {
                    let left = WRITE_DELAY.saturating_sub(since.elapsed());
                    if left.is_zero() {
                        None
                    } else {
                        match rx.recv_timeout(left) {
                            Ok(message) => Some(message),
                            Err(mpsc::RecvTimeoutError::Timeout) => None,
                            Err(mpsc::RecvTimeoutError::Disconnected) => {
                                write_history(&file_path, &entries);
                                return;
                            }
                        }
                    }
                }
                None => match rx.recv() {
                    Ok(message) => Some(message),
                    Err(_) => return,
                },
            };
            let timed_out = first.is_none();
            let mut acks: Vec<mpsc::Sender<()>> = Vec::new();
            for message in first.into_iter().chain(rx.try_iter()) {
                match message {
                    Message::Changed => {
                        dirty_since.get_or_insert_with(std::time::Instant::now);
                    }
                    Message::Flush(ack) => acks.push(ack),
                }
            }
            let hurry = urgent.swap(false, Ordering::SeqCst) || !acks.is_empty();
            if dirty_since.is_some() && (timed_out || hurry) {
                write_history(&file_path, &entries);
                dirty_since = None;
            }
            for ack in acks {
                let _ = ack.send(());
            }
        }
    });
    tx
}

/// Writes the whole history to `file_path`, from a copy taken under the lock.
fn write_history(file_path: &std::path::Path, entries: &Mutex<Vec<HistoryEntry>>) {
    let snapshot = entries.lock().clone();
    match serde_json::to_string(&snapshot) {
        Ok(json) => {
            if let Err(e) = crate::atomic_file::write_atomic(file_path, json.as_bytes()) {
                log::error!("failed to persist history: {e}");
            }
        }
        Err(e) => log::error!("failed to serialise history: {e}"),
    }
}

impl HistoryState {
    pub fn load(data_dir: PathBuf) -> Self {
        let file_path = data_dir.join("history.json");
        let stored: Vec<HistoryEntry> = crate::atomic_file::read_json_or_default(&file_path);
        let before = stored.len();
        let entries: Vec<HistoryEntry> = stored
            .into_iter()
            .filter(|e| crate::url_policy::is_web_content(&e.url))
            .collect();
        let purged = before - entries.len();
        let entries = Arc::new(Mutex::new(entries));
        let urgent = Arc::new(AtomicBool::new(false));
        let state = HistoryState {
            writer: spawn_writer(file_path, entries.clone(), urgent.clone()),
            entries,
            urgent,
        };
        if purged > 0 {
            log::info!("dropped {purged} internal-page entries from history");
            state.save_reliably();
        }
        state
    }

    /// Notes that the history changed, for the writer thread to write out after
    /// `WRITE_DELAY`. Safe to call with the `entries` guard held: this does no
    /// work and never waits.
    fn save(&self) {
        let _ = self.writer.try_send(Message::Changed);
    }

    /// Waits (a few seconds at most) until everything changed so far is on
    /// disk. The writer is a thread of its own and nothing joins it when the
    /// process ends, so a change made just before closing could otherwise
    /// still be waiting out its delay.
    ///
    /// Called with no `entries` guard held: the writer takes that lock to read
    /// the history, and this waits for the writer.
    pub fn flush(&self) {
        let (ack, done) = mpsc::channel();
        if self.writer.send(Message::Flush(ack)).is_ok() {
            let _ = done.recv_timeout(std::time::Duration::from_secs(3));
        }
    }

    /// `save` for anything that removes history: written at once, not after
    /// `WRITE_DELAY`. A "clear history" that waited would leave the old entries
    /// on disk for a moment, and closing inside that moment brought them back
    /// at the next launch. It only raises a flag and notes the change, so it too
    /// is safe with the guard held; a note dropped because the channel is full
    /// still finds the flag set when the writer gets to the ones ahead of it.
    fn save_reliably(&self) {
        self.urgent.store(true, Ordering::SeqCst);
        self.save();
    }

    /// Records a page visit. Called from the tab content webview's
    /// `PageLoadEvent::Finished` handler for every real navigation (address
    /// bar, link clicks, back/forward — anything that finishes loading a
    /// page) and from its same-document counterpart.
    ///
    /// The browser's own pages are refused here rather than only at the call
    /// sites. Callers already skip them, but a caller that forgets writes
    /// something no one can act on — a Settings section is not a place you
    /// can revisit by URL — and that is exactly how
    /// `http://tauri.localhost/settings.html#search` ended up as an
    /// address-bar suggestion. One rule in one place, enforced where the
    /// writing happens.
    pub fn record(&self, url: String, title: String) {
        if !crate::url_policy::is_web_content(&url) {
            return;
        }
        let mut entries = self.entries.lock();
        entries.push(HistoryEntry {
            url,
            title: clamp_title(title),
            visited_at: now_ms(),
        });
        self.save();
    }

    /// Replaces the whole store with a merged view of it — see `crate::sync`.
    ///
    /// A wholesale replacement rather than an import because a merge both
    /// adds and *removes*: history cleared on another device has to go here
    /// too, which `import` (add-only, by design) cannot express. The caller
    /// is responsible for the entries already being deduplicated, which
    /// `sync::merge` guarantees; the order is re-applied here anyway rather
    /// than trusted.
    pub fn replace_all(&self, merged: Vec<HistoryEntry>) {
        let mut entries = self.entries.lock();
        *entries = merged;
        entries.sort_by_key(|e| e.visited_at);
        self.save();
    }

    pub fn clear(&self) {
        let mut entries = self.entries.lock();
        entries.clear();
        self.save_reliably();
    }

    /// Forgets one page: every visit to that exact URL, not just the most
    /// recent one.
    ///
    /// Removing a single visit would be the wrong thing even though the
    /// store keeps visits rather than pages. Someone deleting a suggestion is
    /// saying "stop showing me this", and a URL visited six times would
    /// otherwise need deleting six times to actually go away — the fifth
    /// attempt looking exactly like the first four failed.
    ///
    /// Returns how many visits went, so the caller can tell whether anything
    /// matched.
    pub fn remove_url(&self, url: &str) -> usize {
        let mut entries = self.entries.lock();
        let before = entries.len();
        entries.retain(|e| e.url != url);
        let removed = before - entries.len();
        if removed > 0 {
            self.save_reliably();
        }
        removed
    }

    /// Forgets one visit: the row somebody is looking at, and nothing else.
    ///
    /// The counterpart to `remove_url` above, and the two exist because the
    /// same word means two things in two places. Deleting a *suggestion* in
    /// the address bar means "stop offering me this page", so it takes every
    /// visit — otherwise a page visited six times needs deleting six times.
    /// Deleting a *row* on the history page means that row: the list is one
    /// line per visit, with its own time beside it, and having three of them
    /// disappear because one was deleted would be the page doing something
    /// other than what it showed.
    ///
    /// Matched on the pair, not the URL: `visited_at` is what distinguishes
    /// one line from the next. Only the first match goes, so the same page
    /// visited twice within a millisecond still takes two deletions — two
    /// lines, two rows, two clicks.
    ///
    /// Returns whether anything matched, so a caller can tell a stale row
    /// from a deleted one.
    pub fn remove_visit(&self, url: &str, visited_at: i64) -> bool {
        let mut entries = self.entries.lock();
        let Some(at) = entries
            .iter()
            .position(|e| e.url == url && e.visited_at == visited_at)
        else {
            return false;
        };
        entries.remove(at);
        self.save_reliably();
        true
    }

    /// Drops entries visited at or after `since_ms` — the time-ranged half
    /// of "clear browsing data" (see `commands::privacy`). Everything older
    /// is kept, which is the whole point of picking a range.
    pub fn clear_since(&self, since_ms: i64) {
        let mut entries = self.entries.lock();
        entries.retain(|e| e.visited_at < since_ms);
        self.save_reliably();
    }

    /// Drops entries visited before `cutoff_ms` – the automatic deletion of old
    /// history (`Settings::history_retention_days`). Returns how many went.
    pub fn remove_older_than(&self, cutoff_ms: i64) -> usize {
        let mut entries = self.entries.lock();
        let before = entries.len();
        entries.retain(|e| e.visited_at >= cutoff_ms);
        let removed = before - entries.len();
        if removed > 0 {
            self.save_reliably();
        }
        removed
    }

    /// Drops every entry whose host `keep_hosts` doesn't name — used by
    /// `security::cleanup`'s clear-on-exit sweep, which whitelists trusted
    /// domains rather than wiping history unconditionally.
    ///
    /// Matched through `url_policy::host_matches_list`, like every other
    /// hostname list the user writes. Exact string membership (what this
    /// replaced) meant a person who wrote `example.com` under "keep data for
    /// these sites" still lost every visit to `www.example.com` and to any
    /// subdomain — a setting deleting the very data it promises to keep.
    pub fn clear_except_hosts(&self, keep_hosts: &[String]) {
        let mut entries = self.entries.lock();
        entries.retain(|e| {
            tauri::Url::parse(&e.url)
                .ok()
                .and_then(|u| u.host_str().map(|h| h.to_string()))
                .is_some_and(|h| crate::url_policy::host_matches_list(keep_hosts, &h))
        });
        self.save_reliably();
    }

    /// Best-effort title correction for the most recent entry at `url` —
    /// used when the page's real title becomes available slightly after the
    /// URL was first recorded (see `commands::tabs::install_spa_navigation_tracking`'s
    /// `DocumentTitleChanged` hook).
    pub fn update_last_title(&self, url: &str, title: String) {
        let mut entries = self.entries.lock();
        if let Some(entry) = entries.iter_mut().rev().find(|e| e.url == url) {
            entry.title = clamp_title(title);
        }
        self.save();
    }

    /// Merges `new_entries` in (used by `commands::history::import_history`),
    /// skipping any `(url, visited_at)` pair that already exists so
    /// re-importing the same file is harmless, then re-sorts by
    /// `visited_at` so imported entries interleave correctly with existing
    /// ones instead of just tacking onto the end. Returns how many were
    /// actually new.
    pub fn import(&self, new_entries: Vec<HistoryEntry>) -> usize {
        let mut entries = self.entries.lock();
        let existing: std::collections::HashSet<(String, i64)> = entries
            .iter()
            .map(|e| (e.url.clone(), e.visited_at))
            .collect();

        let mut existing = existing;
        let mut added = 0;
        for entry in new_entries {
            if !existing.insert((entry.url.clone(), entry.visited_at)) {
                continue;
            }
            entries.push(entry);
            added += 1;
        }
        entries.sort_by_key(|e| e.visited_at);
        self.save();
        added
    }

    /// Most recent entries first, optionally filtered to those whose URL or
    /// title contains `query` (case-insensitive).
    pub fn recent(&self, query: Option<&str>, limit: usize) -> Vec<HistoryEntry> {
        self.recent_page(query, 0, limit)
    }

    /// `recent`, starting `offset` matching entries in: the history page reads
    /// the list a screenful at a time rather than all of it at once.
    pub fn recent_page(&self, query: Option<&str>, offset: usize, limit: usize) -> Vec<HistoryEntry> {
        let entries = self.entries.lock();
        let needle = query.map(|q| q.to_lowercase());
        entries
            .iter()
            .rev()
            .filter(|e| match &needle {
                None => true,
                Some(n) if n.is_empty() => true,
                Some(n) => {
                    crate::text::contains_ignore_case(&e.url, n)
                        || crate::text::contains_ignore_case(&e.title, n)
                }
            })
            .skip(offset)
            .take(limit)
            .cloned()
            .collect()
    }

    /// The most-visited exact pages (not just origins), each represented by
    /// its own URL and its own title — used to populate the New Tab page's
    /// shortcut grid instead of a fixed hardcoded list. Aggregated by the
    /// exact URL (not scheme+host) so a shortcut's label always matches
    /// where clicking it actually goes: a shortcut titled with a specific
    /// video's name opens that video, not just the site's homepage. Ties
    /// (equal visit_count) break toward whichever was visited more
    /// recently, so a single fresh visit to a new page can still surface it
    /// above older, equally-visited ones.
    pub fn top_sites(&self, limit: usize) -> Vec<TopSite> {
        let entries = self.entries.lock();

        struct Agg {
            count: u32,
            latest_at: i64,
            latest_title: String,
        }
        let mut by_url: HashMap<String, Agg> = HashMap::new();

        for entry in entries.iter() {
            if tauri::Url::parse(&entry.url).is_err() {
                continue;
            }
            let agg = by_url.entry(entry.url.clone()).or_insert(Agg {
                count: 0,
                latest_at: i64::MIN,
                latest_title: entry.title.clone(),
            });
            agg.count += 1;
            if entry.visited_at >= agg.latest_at {
                agg.latest_at = entry.visited_at;
                agg.latest_title = entry.title.clone();
            }
        }

        let mut sites: Vec<(TopSite, i64)> = by_url
            .into_iter()
            .map(|(url, agg)| {
                (
                    TopSite {
                        url,
                        label: agg.latest_title,
                        visit_count: agg.count,
                    },
                    agg.latest_at,
                )
            })
            .collect();
        sites.sort_by(|(a, a_at), (b, b_at)| {
            b.visit_count
                .cmp(&a.visit_count)
                .then(b_at.cmp(a_at))
                .then(a.url.cmp(&b.url))
        });
        sites.truncate(limit);
        sites.into_iter().map(|(site, _)| site).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state_with(entries: Vec<HistoryEntry>) -> HistoryState {
        let dir = tempfile::tempdir().unwrap();
        let state = HistoryState::load(dir.path().to_path_buf());
        *state.entries.lock() = entries;
        state
    }

    fn entry(url: &str, title: &str, visited_at: i64) -> HistoryEntry {
        HistoryEntry {
            url: url.into(),
            title: title.into(),
            visited_at,
        }
    }

    #[test]
    fn history_has_no_length_limit() {
        let state = state_with(vec![]);
        for i in 0..6000 {
            state.record(format!("https://example.com/{i}"), "page".into());
        }
        assert_eq!(state.entries.lock().len(), 6000, "the oldest visits are kept, not dropped");
        assert_eq!(state.recent(None, usize::MAX).len(), 6000);
    }

    #[test]
    fn a_page_of_history_starts_where_the_last_one_ended() {
        let state = state_with((0..10).map(|i| entry(&format!("https://e.example/{i}"), "t", i)).collect());
        let at = |offset, limit| -> Vec<i64> {
            state.recent_page(None, offset, limit).iter().map(|e| e.visited_at).collect()
        };
        assert_eq!(at(0, 4), vec![9, 8, 7, 6]);
        assert_eq!(at(4, 4), vec![5, 4, 3, 2]);
        assert_eq!(at(8, 4), vec![1, 0], "the last page is short");
        assert!(at(10, 4).is_empty(), "past the end is empty, not an error");
        // The offset counts matches, not stored entries.
        let found = state.recent_page(Some("/7"), 0, 5);
        assert_eq!(found.len(), 1);
        assert!(state.recent_page(Some("/7"), 1, 5).is_empty());
    }

    fn file_len(path: &std::path::Path) -> Option<usize> {
        let text = std::fs::read_to_string(path).ok()?;
        Some(serde_json::from_str::<Vec<serde_json::Value>>(&text).ok()?.len())
    }

    #[test]
    fn changes_reach_the_file_when_flushed() {
        let dir = tempfile::tempdir().unwrap();
        let state = HistoryState::load(dir.path().to_path_buf());
        state.record("https://a.example/".into(), "a".into());
        state.record("https://b.example/".into(), "b".into());
        state.flush();
        assert_eq!(file_len(&dir.path().join("history.json")), Some(2));
    }

    /// Clearing must not leave the old history on disk for a delay: closing in
    /// that moment would bring it back at the next launch.
    #[test]
    fn removing_history_is_written_without_waiting_out_the_delay() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("history.json");
        let state = HistoryState::load(dir.path().to_path_buf());
        state.record("https://a.example/".into(), "a".into());
        state.flush();
        assert_eq!(file_len(&file), Some(1));

        state.clear();
        let started = std::time::Instant::now();
        while file_len(&file) != Some(0) && started.elapsed() < WRITE_DELAY / 2 {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert_eq!(file_len(&file), Some(0), "still on disk after {:?}", started.elapsed());
    }

    /// A page load is not worth a write of the whole file on its own.
    #[test]
    fn an_ordinary_visit_waits_for_the_delay_so_a_burst_is_one_write() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("history.json");
        let state = HistoryState::load(dir.path().to_path_buf());
        state.record("https://a.example/".into(), "a".into());
        std::thread::sleep(WRITE_DELAY / 4);
        assert_eq!(file_len(&file), None, "written before the delay was up");
        state.flush();
        assert_eq!(file_len(&file), Some(1));
    }

    /// Nothing that is not a real, revisitable web page gets in — a
    /// Settings section is not a place anyone can navigate back to by URL.
    #[test]
    fn the_browsers_own_pages_are_not_recorded() {
        let state = state_with(vec![]);

        state.record(
            "http://tauri.localhost/settings.html#search".into(),
            "Settings".into(),
        );
        state.record("browser://newtab".into(), "New Tab".into());
        state.record("https://example.com/".into(), "Example".into());

        let left = state.entries.lock().clone();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].url, "https://example.com/");
    }

    /// Histories written before that rule existed are full of those rows,
    /// and they came back as address-bar suggestions and top sites until
    /// they were swept on load.
    #[test]
    fn loading_drops_internal_page_entries_written_by_earlier_builds() {
        let dir = tempfile::tempdir().unwrap();
        let stored = vec![
            entry(
                "http://tauri.localhost/settings.html#search",
                "tauri.localhost",
                100,
            ),
            entry("https://example.com/", "Example", 200),
            entry("http://tauri.localhost/newtab.html", "tauri.localhost", 300),
        ];
        crate::atomic_file::write_atomic(
            &dir.path().join("history.json"),
            serde_json::to_string(&stored).unwrap().as_bytes(),
        )
        .unwrap();

        let state = HistoryState::load(dir.path().to_path_buf());

        let left = state.entries.lock().clone();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].url, "https://example.com/");
    }

    /// The history page lists one line per visit, so deleting a line must
    /// take that line — the other visits to the same page are other lines and
    /// stay where they are.
    #[test]
    fn removing_a_visit_takes_that_visit_only() {
        let state = state_with(vec![
            entry("https://a.example/", "A", 100),
            entry("https://a.example/", "A", 200),
            entry("https://b.example/", "B", 300),
        ]);

        assert!(state.remove_visit("https://a.example/", 200));

        let left = state.entries.lock().clone();
        assert_eq!(left.len(), 2);
        assert_eq!(left[0].visited_at, 100);
        assert_eq!(left[1].url, "https://b.example/");
    }

    /// A row that has already gone — deleted in another window, swept by the
    /// clear-on-exit rule — is not an error, and must not take a different
    /// visit with it as a consolation.
    #[test]
    fn removing_a_visit_that_is_not_there_changes_nothing() {
        let state = state_with(vec![entry("https://a.example/", "A", 100)]);

        assert!(!state.remove_visit("https://a.example/", 999));
        assert!(!state.remove_visit("https://gone.example/", 100));
        assert_eq!(state.entries.lock().len(), 1);
    }

    /// The two deletions mean different things and must keep meaning them:
    /// one row from the history page, every visit from the address bar.
    #[test]
    fn removing_a_url_still_takes_every_visit_to_it() {
        let state = state_with(vec![
            entry("https://a.example/", "A", 100),
            entry("https://a.example/", "A", 200),
            entry("https://b.example/", "B", 300),
        ]);

        assert_eq!(state.remove_url("https://a.example/"), 2);
        assert_eq!(state.entries.lock().len(), 1);
    }

    #[test]
    fn top_sites_ranks_by_visit_count() {
        let state = state_with(vec![
            entry("https://a.test/", "A", 1),
            entry("https://a.test/", "A", 2),
            entry("https://b.test/", "B", 3),
        ]);
        let sites = state.top_sites(10);
        assert_eq!(sites[0].url, "https://a.test/");
        assert_eq!(sites[0].visit_count, 2);
        assert_eq!(sites[1].url, "https://b.test/");
    }

    /// Equal visit counts break toward the more recently visited page — the
    /// behaviour this function documents, which the count-only sort never
    /// actually implemented.
    #[test]
    fn equal_counts_break_toward_the_more_recent_visit() {
        let state = state_with(vec![
            entry("https://old.test/", "Old", 100),
            entry("https://new.test/", "New", 900),
            entry("https://mid.test/", "Mid", 500),
        ]);
        let urls: Vec<String> = state.top_sites(10).into_iter().map(|s| s.url).collect();
        assert_eq!(
            urls,
            vec![
                "https://new.test/".to_string(),
                "https://mid.test/".to_string(),
                "https://old.test/".to_string(),
            ]
        );
    }

    /// Same input must always produce the same order — the New Tab grid
    /// reshuffling between runs was `HashMap` iteration order leaking out.
    #[test]
    fn ordering_is_deterministic_for_identical_input() {
        let entries: Vec<HistoryEntry> = (0..25)
            .map(|i| entry(&format!("https://s{i}.test/"), "S", 1_000))
            .collect();
        let first: Vec<String> = state_with(entries.clone())
            .top_sites(10)
            .into_iter()
            .map(|s| s.url)
            .collect();
        for _ in 0..5 {
            let again: Vec<String> = state_with(entries.clone())
                .top_sites(10)
                .into_iter()
                .map(|s| s.url)
                .collect();
            assert_eq!(first, again, "top_sites order is not stable");
        }
    }

    #[test]
    fn import_skips_duplicates_of_stored_and_of_each_other() {
        let state = state_with(vec![entry("https://a.test/", "A", 100)]);

        let added = state.import(vec![
            entry("https://a.test/", "A", 100),
            entry("https://b.test/", "B", 200),
            entry("https://b.test/", "B", 200),
        ]);
        assert_eq!(added, 1, "a duplicate inside the imported file was counted");
        assert_eq!(state.entries.lock().len(), 2);

        assert_eq!(state.import(vec![entry("https://b.test/", "B", 200)]), 0);
    }

    #[test]
    fn the_label_comes_from_the_most_recent_visit() {
        let state = state_with(vec![
            entry("https://a.test/", "Old title", 100),
            entry("https://a.test/", "New title", 200),
        ]);
        assert_eq!(state.top_sites(1)[0].label, "New title");
    }
}
