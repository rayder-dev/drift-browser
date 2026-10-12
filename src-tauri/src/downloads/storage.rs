use parking_lot::Mutex;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// Hard cap on stored entries — same rationale as history's `MAX_ENTRIES`.
const MAX_ENTRIES: usize = 500;

#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum DownloadState {
    InProgress,
    /// Stopped by the user (`pause_download`) — the partial file and
    /// `received_bytes` are kept, so `resume_download` can continue right
    /// where it left off.
    Paused,
    /// Stopped by a network error rather than the user — functionally the
    /// same as `Paused` (partial file + `received_bytes` kept, resumable)
    /// but shown differently so the user can tell "I did this" from
    /// "the network did this". Also what an `InProgress` download from a
    /// previous run becomes on the next launch — see `DownloadsState::load`
    /// — since whatever `tokio` task was actually streaming it is gone.
    Interrupted,
    Completed,
    Failed,
    /// Stopped by the user via `cancel_download` and never resumable — kept
    /// in history (unlike the old behavior of just deleting the list entry)
    /// so "searchable history" still shows it happened, matching how a
    /// real browser's downloads page keeps cancelled entries too.
    Cancelled,
}

/// What kind of fetch a download is. See `DownloadEntry::source`.
#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub enum DownloadSource {
    /// One URL, one file: the original `reqwest` transfer, resumable.
    #[default]
    Direct,
    /// An HLS playlist (`.m3u8`).
    Hls,
    /// A DASH manifest (`.mpd`).
    Dash,
    /// A web page whose video yt-dlp locates itself.
    Page,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadEntry {
    pub id: String,
    pub url: String,
    pub filename: String,
    /// Final destination path. While `state` is `InProgress`/`Paused`/
    /// `Interrupted`, the actual bytes-so-far live at `{path}.part` (see
    /// `downloads::manager::part_path`) — `path` itself only exists once
    /// `Completed`.
    pub path: String,
    pub state: DownloadState,
    /// Unix epoch, milliseconds.
    pub started_at: i64,
    /// Bytes downloaded so far. Kept live (throttled) while streaming, but
    /// the authoritative value at any pause/resume/interruption boundary is
    /// always re-read from the `.part` file's actual size on disk (see
    /// `downloads::manager`) — this field can lag that by up to one
    /// progress-throttle interval.
    #[serde(default)]
    pub received_bytes: i64,
    /// `None` until the server's response reveals a size (or for a
    /// chunked/unknown-length response, forever).
    #[serde(default)]
    pub total_bytes: Option<i64>,
    /// Whether the server's initial response advertised range-request
    /// support (`Accept-Ranges: bytes`) — purely informational for the UI;
    /// `manager::resume` always attempts a range request regardless and
    /// falls back to restarting from scratch if the server responds with a
    /// full `200` instead of a partial `206`.
    #[serde(default)]
    pub supports_range: Option<bool>,
    /// Transferred by WebView2 itself rather than `DownloadManager` -- a
    /// file the page generated (`blob:`/`data:`) or one answering a form's
    /// POST (see `downloads::native::begin_in_page`). Nothing here can pause
    /// or re-fetch one of those: fetching the address again gets something
    /// else, or nothing at all.
    #[serde(default)]
    pub by_engine: bool,
    /// How the bytes are fetched. Anything but `Direct` is a media job
    /// (`downloads::jobs`): a stream rebuilt from segments, or a page handed
    /// to yt-dlp. Those cannot continue from a `.part` file, so pausing one
    /// and resuming it starts the job over.
    #[serde(default)]
    pub source: DownloadSource,
    /// Why the download stopped, as a short code the page turns into words
    /// (`http_403`, `html_response`, `drm`, …) — see `downloads::failure`.
    /// Cleared when the download is started again.
    #[serde(default)]
    pub error: Option<String>,
    /// The one line of evidence behind `error` that is worth showing: a status
    /// text, a `Content-Type`, the last line a tool printed.
    #[serde(default)]
    pub detail: Option<String>,
    /// What the job is doing right now when that is not "downloading bytes":
    /// `fetching-ffmpeg`, `fetching-yt-dlp`, `merging`. A code, like `error`.
    #[serde(default)]
    pub note: Option<String>,
    /// The page the stream was found on. A media job that fails on the stream
    /// itself falls back to handing this to yt-dlp, and a restarted one needs
    /// it to build the same request headers again.
    #[serde(default)]
    pub page_url: Option<String>,
    /// Never persisted (see `save`) or sent to the frontend — only used
    /// in-memory to keep incognito downloads out of `downloads.json`, the
    /// same way incognito tabs never write to history.
    #[serde(skip)]
    pub incognito: bool,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub struct DownloadsState {
    pub entries: Mutex<Vec<DownloadEntry>>,
    file_path: PathBuf,
    next_id: Mutex<u64>,
}

impl DownloadsState {
    pub fn load(data_dir: PathBuf) -> Self {
        let file_path = data_dir.join("downloads.json");
        let mut entries: Vec<DownloadEntry> = crate::atomic_file::read_json_or_default(&file_path);

        let mut needs_save = false;
        for entry in entries.iter_mut() {
            if entry.state == DownloadState::InProgress {
                // One WebView2 was transferring went with the process, and
                // cannot be continued from here.
                entry.state = if entry.by_engine {
                    DownloadState::Failed
                } else {
                    DownloadState::Interrupted
                };
                needs_save = true;
            }
        }

        let next_id = entries
            .iter()
            .filter_map(|e| e.id.parse::<u64>().ok())
            .max()
            .unwrap_or(0);
        let state = DownloadsState {
            entries: Mutex::new(entries),
            file_path,
            next_id: Mutex::new(next_id),
        };
        if needs_save {
            let entries = state.entries.lock();
            state.save(&entries);
        }
        state
    }

    /// Persists every entry except incognito ones — see `DownloadEntry::incognito`.
    ///
    /// Deferred rather than written inline: every caller of this is reached
    /// from inside the download manager's `async` tasks, where a direct
    /// `write_atomic` would park a tokio worker thread on an fsync. See
    /// `atomic_file::Persister`. Ordering is still guaranteed, and the
    /// shutdown path flushes the queue (see `lib.rs`'s `Destroyed`
    /// handler), so nothing queued here is lost to process exit.
    fn save(&self, entries: &[DownloadEntry]) {
        let persistable: Vec<&DownloadEntry> = entries.iter().filter(|e| !e.incognito).collect();
        crate::atomic_file::write_json_deferred(&self.file_path, &persistable);
    }

    /// Records a new download as it starts (see
    /// `downloads::native::install`'s `DownloadStarting` handler). Returns
    /// the new entry's id, which `downloads::manager::DownloadManager` uses
    /// for everything else about this download from here on.
    pub fn start(&self, url: String, filename: String, path: String, incognito: bool) -> String {
        let id = {
            let mut next_id = self.next_id.lock();
            *next_id += 1;
            next_id.to_string()
        };
        let mut entries = self.entries.lock();
        entries.push(DownloadEntry {
            id: id.clone(),
            url,
            filename,
            path,
            state: DownloadState::InProgress,
            started_at: now_ms(),
            received_bytes: 0,
            total_bytes: None,
            supports_range: None,
            by_engine: false,
            source: DownloadSource::Direct,
            error: None,
            detail: None,
            note: None,
            page_url: None,
            incognito,
        });
        if entries.len() > MAX_ENTRIES {
            let excess = entries.len() - MAX_ENTRIES;
            entries.drain(0..excess);
        }
        self.save(&entries);
        id
    }

    /// Records what kind of fetch a download is and where it came from; see
    /// `DownloadEntry::source` and `page_url`.
    pub fn set_source(&self, id: &str, source: DownloadSource, page_url: Option<String>) {
        let mut entries = self.entries.lock();
        if let Some(entry) = entries.iter_mut().find(|e| e.id == id) {
            entry.source = source;
            entry.page_url = page_url;
        }
        self.save(&entries);
    }

    /// Says why a download stopped (or `None, None` when it starts again).
    /// Does not save by itself: every caller follows it with `set_state`.
    pub fn set_failure(&self, id: &str, error: Option<String>, detail: Option<String>) {
        let mut entries = self.entries.lock();
        if let Some(entry) = entries.iter_mut().find(|e| e.id == id) {
            entry.error = error;
            entry.detail = detail;
        }
    }

    /// What a media job is busy with besides moving bytes; `None` when it is
    /// back to plain downloading. Transient, so it is not saved.
    pub fn set_note(&self, id: &str, note: Option<&str>) {
        let mut entries = self.entries.lock();
        if let Some(entry) = entries.iter_mut().find(|e| e.id == id) {
            entry.note = note.map(str::to_string);
        }
    }

    /// Re-points a download at another file name (a job that only learns the
    /// extension once the stream is probed).
    pub fn rename_target(&self, id: &str, path: String, filename: String) {
        let mut entries = self.entries.lock();
        if let Some(entry) = entries.iter_mut().find(|e| e.id == id) {
            entry.path = path;
            entry.filename = filename;
        }
        self.save(&entries);
    }

    /// Marks a download as one WebView2 transfers itself; see `by_engine`.
    pub fn mark_by_engine(&self, id: &str) {
        let mut entries = self.entries.lock();
        if let Some(entry) = entries.iter_mut().find(|e| e.id == id) {
            entry.by_engine = true;
        }
        self.save(&entries);
    }

    pub fn get(&self, id: &str) -> Option<DownloadEntry> {
        self.entries.lock().iter().find(|e| e.id == id).cloned()
    }

    pub fn set_state(&self, id: &str, state: DownloadState) {
        let mut entries = self.entries.lock();
        if let Some(entry) = entries.iter_mut().find(|e| e.id == id) {
            entry.state = state;
        }
        self.save(&entries);
    }

    /// Marks a download `Completed`, with its final path/filename (which
    /// can differ from the ones `start` recorded if `unique_download_path`
    /// had to disambiguate against a same-named file that appeared during
    /// the download).
    pub fn finish(&self, id: &str, path: String, filename: String) {
        let mut entries = self.entries.lock();
        if let Some(entry) = entries.iter_mut().find(|e| e.id == id) {
            entry.state = DownloadState::Completed;
            entry.path = path;
            entry.filename = filename;
            entry.error = None;
            entry.detail = None;
            entry.note = None;
        }
        self.save(&entries);
    }

    /// Updates live progress for an in-progress download — called (throttled
    /// to every 200ms there) from `downloads::manager`'s streaming loop.
    ///
    /// Deliberately does *not* persist. This used to rewrite the whole
    /// downloads.json on every tick, i.e. five full-file writes per second
    /// per active download — thousands of rewrites over a single large
    /// transfer, all while holding the entries lock. Progress is ephemeral:
    /// every path that ends a download (`pause`, `mark_interrupted`,
    /// `finalize`) calls this and then immediately follows it with a
    /// `set_state`/`finish` that *does* save, so the final byte count is
    /// still durable. And on restart the authoritative resume offset is the
    /// `.part` file's actual size on disk (see `DownloadManager::resume`),
    /// never the persisted counter.
    pub fn update_progress(&self, id: &str, received_bytes: i64, total_bytes: Option<i64>) {
        let mut entries = self.entries.lock();
        if let Some(entry) = entries.iter_mut().find(|e| e.id == id) {
            entry.received_bytes = received_bytes;
            entry.total_bytes = total_bytes;
        }
    }

    pub fn set_supports_range(&self, id: &str, supports_range: bool) {
        let mut entries = self.entries.lock();
        if let Some(entry) = entries.iter_mut().find(|e| e.id == id) {
            entry.supports_range = Some(supports_range);
        }
        self.save(&entries);
    }

    /// Empties the list, handing back what was in it.
    ///
    /// The entries come back because a record is not the only thing a
    /// download leaves: one that never finished has a `.part` file, and the
    /// caller is the only place that can decide what to do about it (see
    /// `commands::downloads`). Nothing here touches the disk.
    pub fn clear(&self) -> Vec<DownloadEntry> {
        let mut entries = self.entries.lock();
        let removed = std::mem::take(&mut *entries);
        self.save(&entries);
        removed
    }

    /// Drops entries started at or after `since_ms` — the time-ranged half
    /// of "clear browsing data", exactly as `HistoryState::clear_since` is
    /// for history. Without it, picking "the last hour" and "download list"
    /// emptied the whole list however old the entries were.
    pub fn clear_since(&self, since_ms: i64) -> Vec<DownloadEntry> {
        let mut entries = self.entries.lock();
        let mut removed = Vec::new();
        entries.retain(|entry| {
            if entry.started_at >= since_ms {
                removed.push(entry.clone());
                false
            } else {
                true
            }
        });
        if !removed.is_empty() {
            self.save(&entries);
        }
        removed
    }

    /// Forgets one entry, handing it back for the same reason `clear` does.
    pub fn remove(&self, id: &str) -> Option<DownloadEntry> {
        let mut entries = self.entries.lock();
        let at = entries.iter().position(|e| e.id == id)?;
        let removed = entries.remove(at);
        self.save(&entries);
        Some(removed)
    }

    /// Most recent downloads first.
    pub fn list(&self) -> Vec<DownloadEntry> {
        let entries = self.entries.lock();
        entries.iter().rev().cloned().collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state() -> (tempfile::TempDir, DownloadsState) {
        let dir = tempfile::tempdir().unwrap();
        let state = DownloadsState::load(dir.path().to_path_buf());
        (dir, state)
    }

    fn entry(id: &str, started_at: i64) -> DownloadEntry {
        DownloadEntry {
            id: id.into(),
            url: "https://example.com/f.bin".into(),
            filename: "f.bin".into(),
            path: format!("/downloads/{id}.bin"),
            state: DownloadState::Completed,
            started_at,
            received_bytes: 1,
            total_bytes: Some(1),
            supports_range: None,
            by_engine: false,
            source: DownloadSource::Direct,
            error: None,
            detail: None,
            note: None,
            page_url: None,
            incognito: false,
        }
    }

    /// A list written before media jobs existed has none of the new fields;
    /// it must still load, as plain direct downloads with nothing to explain.
    #[test]
    fn an_old_list_loads_with_the_new_fields_defaulted() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("downloads.json"),
            br#"[{"id":"1","url":"https://a.test/f.bin","filename":"f.bin","path":"/d/f.bin","state":"completed","startedAt":5}]"#,
        )
        .unwrap();
        let state = DownloadsState::load(dir.path().to_path_buf());
        let entries = state.entries.lock();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].source, DownloadSource::Direct);
        assert!(entries[0].error.is_none() && entries[0].page_url.is_none());
    }

    /// The time range is the whole point of the picker beside it: clearing
    /// "the last hour" used to take the entire list, however old.
    #[test]
    fn clearing_a_range_leaves_everything_older_alone() {
        let (_dir, state) = state();
        *state.entries.lock() = vec![entry("old", 1_000), entry("recent", 9_000)];

        let removed = state.clear_since(5_000);

        assert_eq!(removed.len(), 1);
        assert_eq!(removed[0].id, "recent");
        let left = state.entries.lock().clone();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].id, "old");
    }

    /// An entry exactly on the boundary is inside the range — the same rule
    /// `HistoryState::clear_since` keeps.
    #[test]
    fn an_entry_on_the_boundary_is_cleared() {
        let (_dir, state) = state();
        *state.entries.lock() = vec![entry("boundary", 5_000)];
        assert_eq!(state.clear_since(5_000).len(), 1);
        assert!(state.entries.lock().is_empty());
    }

    #[test]
    fn clearing_a_range_that_matches_nothing_changes_nothing() {
        let (_dir, state) = state();
        *state.entries.lock() = vec![entry("old", 1_000)];
        assert!(state.clear_since(5_000).is_empty());
        assert_eq!(state.entries.lock().len(), 1);
    }

    /// Both come back so the caller can deal with the `.part` files of
    /// anything that never finished — see `commands::downloads`.
    #[test]
    fn clearing_and_removing_hand_back_what_they_took() {
        let (_dir, state) = state();
        *state.entries.lock() = vec![entry("a", 1), entry("b", 2)];

        let removed = state.remove("a").expect("entry was there");
        assert_eq!(removed.id, "a");
        assert!(
            state.remove("a").is_none(),
            "a second removal found something"
        );

        let rest = state.clear();
        assert_eq!(rest.len(), 1);
        assert_eq!(rest[0].id, "b");
        assert!(state.entries.lock().is_empty());
    }
}
