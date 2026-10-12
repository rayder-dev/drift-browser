use std::io::Write;
use std::path::Path;

/// Writes `contents` to `path` atomically: into a sibling temporary file
/// first, flushed to disk, then renamed over the destination.
///
/// Every persisted store in this app (settings, history, bookmarks,
/// downloads, permissions, tab groups, workspaces, the session
/// snapshot, the plugin registry) previously used `std::fs::write` straight
/// onto the real file. That opens with `TRUNCATE_EXISTING` and then writes,
/// so the file is *empty or partial* for the whole duration of the write.
/// A crash, a force-quit, or a power loss in that window leaves malformed
/// JSON on disk — and since every loader here does
/// `serde_json::from_str(..).ok().unwrap_or_default()`, that parses as
/// "nothing" and the user silently loses all their bookmarks, history or
/// settings with no error shown anywhere.
///
/// `rename` over an existing file is atomic on NTFS (Rust maps it to
/// `MoveFileEx` with `MOVEFILE_REPLACE_EXISTING`) and on POSIX, so a reader
/// only ever observes the complete old file or the complete new one. The
/// explicit `sync_all` before the rename is what makes that hold across a
/// power loss rather than just a process crash: without it the rename can
/// reach disk before the data it points at.
///
/// Returns `Err` if the write could not be completed; the destination is
/// left untouched in that case.
pub fn write_atomic(path: &Path, contents: &[u8]) -> std::io::Result<()> {
    let parent = path.parent().ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "path has no parent directory",
        )
    })?;
    std::fs::create_dir_all(parent)?;

    static TMP_COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let unique = TMP_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let stem = path.file_name().unwrap_or_default().to_string_lossy();
    let tmp_path = parent.join(format!(".{stem}.{}.{unique}.tmp", std::process::id()));

    {
        let mut file = std::fs::File::create(&tmp_path)?;
        file.write_all(contents)?;
        file.sync_all()?;
    }

    match std::fs::rename(&tmp_path, path) {
        Ok(()) => Ok(()),
        Err(e) => {
            let _ = std::fs::remove_file(&tmp_path);
            Err(e)
        }
    }
}

/// Loads and deserializes a JSON store, quarantining the file if it exists
/// but can't be parsed.
///
/// Every store here previously did
/// `read_to_string(..).ok().and_then(|r| from_str(&r).ok()).unwrap_or_default()`,
/// which treats "this file is corrupt" and "this file doesn't exist yet" as
/// the same thing: start empty. The next mutation then overwrites the
/// damaged file, so the user's bookmarks or history were destroyed for good,
/// silently, with the evidence gone.
///
/// Now a file that exists but doesn't parse is renamed aside to
/// `<name>.corrupt-<timestamp>` before the store starts empty. Behaviour is
/// otherwise unchanged — the app still comes up rather than refusing to
/// start — but the data is preserved on disk and can be recovered by hand,
/// and there's a log line saying so.
pub fn read_json_or_default<T: serde::de::DeserializeOwned + Default>(path: &Path) -> T {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return T::default();
    };
    match serde_json::from_str(strip_bom(&raw)) {
        Ok(value) => value,
        Err(e) => {
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let quarantine = quarantine_path(path, stamp);
            log::error!(
                "{} is corrupt ({e}); preserving it as {} and starting empty",
                path.display(),
                quarantine.display()
            );
            let _ = std::fs::rename(path, &quarantine);
            prune_quarantine(path, QUARANTINE_KEEP);
            T::default()
        }
    }
}

/// How many quarantined copies of one store are kept. Each is a full copy of
/// the store (settings hold the sync passphrase, history holds every
/// address), and they used to pile up forever.
const QUARANTINE_KEEP: usize = 2;

/// Deletes all but the newest `keep` `<name>.corrupt-*` copies beside `path`.
fn prune_quarantine(path: &Path, keep: usize) {
    let Some(dir) = path.parent() else { return };
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let prefix = format!("{name}.corrupt-");
    let Ok(read) = std::fs::read_dir(dir) else { return };
    let mut found: Vec<(std::time::SystemTime, std::path::PathBuf)> = read
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with(&prefix))
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .collect();
    found.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, old) in found.into_iter().skip(keep) {
        let _ = std::fs::remove_file(old);
    }
}

/// `raw` without a leading UTF-8 byte-order mark.
///
/// Notepad and PowerShell 5.1's `Set-Content -Encoding utf8` both write one,
/// and serde_json refuses it as "expected value at line 1 column 1". A
/// `settings.json` touched by hand that way was therefore taken for corrupt,
/// moved aside, and every setting started over from the defaults.
pub fn strip_bom(raw: &str) -> &str {
    raw.strip_prefix('\u{feff}').unwrap_or(raw)
}

/// Where a file that failed to parse gets moved aside to.
///
/// Appends to the whole file name (`history.json` -> `history.json.corrupt-<t>`)
/// rather than going through `with_extension`, which *replaces* the
/// extension: that produced `history.corrupt-<t>`, losing the `.json` the
/// doc comment promises and — worse — mapping `downloads.json` and
/// `downloads.dat` onto the same quarantine name, so two stores going
/// corrupt in the same second meant the second one silently overwrote the
/// first one's evidence. The trailing counter covers the same-second,
/// same-file case (a store re-read after a failed repair).
fn quarantine_path(path: &Path, stamp: u64) -> std::path::PathBuf {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let base = path.with_file_name(format!("{name}.corrupt-{stamp}"));
    if !base.exists() {
        return base;
    }
    for n in 1..1000 {
        let candidate = path.with_file_name(format!("{name}.corrupt-{stamp}.{n}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    base
}

/// Convenience wrapper for the common "serialize to JSON, persist, ignore
/// failure" pattern these stores use. Failure is logged rather than
/// propagated: callers are mutation methods with no error channel, and the
/// in-memory state stays correct regardless — the only consequence is that
/// this particular change may not survive a restart.
pub fn write_json_atomic<T: serde::Serialize>(path: &Path, value: &T) {
    match serde_json::to_vec(value) {
        Ok(bytes) => {
            if let Err(e) = write_atomic(path, &bytes) {
                log::error!("failed to persist {}: {e}", path.display());
            }
        }
        Err(e) => log::error!("failed to serialize {}: {e}", path.display()),
    }
}

/// Off-thread, order-preserving, coalescing file persister.
///
/// `write_atomic` fsyncs, which is a genuinely blocking syscall. That is
/// fine when the caller is a synchronous command handler, but the download
/// manager reaches it from inside `async` tasks (every pause/resume/
/// interrupt/finish transition calls `DownloadsState::save`), where it
/// parks a whole tokio worker thread for the duration of a disk flush and
/// stalls unrelated async work sharing the runtime.
///
/// Handing the write to a dedicated OS thread fixes that, but naively
/// spawning one task per write would let two writes to the same path land
/// out of order and publish stale state. This keeps a single worker thread
/// and a *pending map keyed by path*, which gives two properties at once:
/// writes to one path are strictly ordered, and a burst of updates to the
/// same path collapses into one disk write of the newest value. That
/// coalescing is exactly right for these stores, where every write is a
/// full snapshot of the whole file rather than a delta.
pub struct Persister {
    inner: std::sync::Mutex<PersistQueue>,
    /// Signals both directions: worker waits on it for new work, `flush`
    /// waits on it for the queue to drain.
    cv: std::sync::Condvar,
}

#[derive(Default)]
struct PersistQueue {
    /// Newest pending bytes per destination path.
    pending: std::collections::HashMap<std::path::PathBuf, Vec<u8>>,
    /// True while the worker is mid-write, so `flush` doesn't return
    /// between the worker taking work off the queue and finishing it.
    writing: bool,
}

impl Persister {
    pub fn global() -> &'static Persister {
        static GLOBAL: std::sync::OnceLock<&'static Persister> = std::sync::OnceLock::new();
        GLOBAL.get_or_init(|| {
            let persister: &'static Persister = Box::leak(Box::new(Persister {
                inner: std::sync::Mutex::new(PersistQueue::default()),
                cv: std::sync::Condvar::new(),
            }));
            std::thread::Builder::new()
                .name("drift-persist".into())
                .spawn(move || persister.run())
                .expect("failed to spawn persistence thread");
            persister
        })
    }

    /// Queues `bytes` to be written to `path`, replacing any write to the
    /// same path that has not started yet. Returns immediately.
    pub fn queue(&self, path: std::path::PathBuf, bytes: Vec<u8>) {
        let mut queue = match self.inner.lock() {
            Ok(q) => q,
            Err(poisoned) => poisoned.into_inner(),
        };
        queue.pending.insert(path, bytes);
        self.cv.notify_all();
    }

    /// Blocks until every queued write has been flushed to disk. Called at
    /// shutdown so deferred state can't be lost to process exit.
    pub fn flush(&self) {
        let mut queue = match self.inner.lock() {
            Ok(q) => q,
            Err(poisoned) => poisoned.into_inner(),
        };
        while !queue.pending.is_empty() || queue.writing {
            queue = match self.cv.wait(queue) {
                Ok(q) => q,
                Err(poisoned) => poisoned.into_inner(),
            };
        }
    }

    fn run(&self) -> ! {
        loop {
            let (path, bytes) = {
                let mut queue = match self.inner.lock() {
                    Ok(q) => q,
                    Err(poisoned) => poisoned.into_inner(),
                };
                loop {
                    if let Some(path) = queue.pending.keys().next().cloned() {
                        let bytes = queue.pending.remove(&path).unwrap_or_default();
                        queue.writing = true;
                        break (path, bytes);
                    }
                    self.cv.notify_all();
                    queue = match self.cv.wait(queue) {
                        Ok(q) => q,
                        Err(poisoned) => poisoned.into_inner(),
                    };
                }
            };

            if let Err(e) = write_atomic(&path, &bytes) {
                log::error!("failed to persist {}: {e}", path.display());
            }

            let mut queue = match self.inner.lock() {
                Ok(q) => q,
                Err(poisoned) => poisoned.into_inner(),
            };
            queue.writing = false;
            self.cv.notify_all();
        }
    }
}

/// Deferred counterpart to [`write_json_atomic`], for callers on async
/// runtime threads. See [`Persister`] for why the write is moved off-thread
/// rather than simply wrapped in `spawn_blocking`.
pub fn write_json_deferred<T: serde::Serialize>(path: &Path, value: &T) {
    match serde_json::to_vec(value) {
        Ok(bytes) => Persister::global().queue(path.to_path_buf(), bytes),
        Err(e) => log::error!("failed to serialize {}: {e}", path.display()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_and_reads_back() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("store.json");
        write_atomic(&path, b"{\"a\":1}").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{\"a\":1}");
    }

    #[test]
    fn overwrites_existing_file_completely() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("store.json");
        write_atomic(&path, b"aaaaaaaaaaaaaaaaaaaa").unwrap();
        write_atomic(&path, b"bb").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "bb");
    }

    #[test]
    fn creates_missing_parent_directories() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested").join("deeper").join("store.json");
        write_atomic(&path, b"x").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "x");
    }

    #[test]
    fn leaves_no_temp_files_behind() {
        let dir = tempfile::tempdir().unwrap();
        write_atomic(&dir.path().join("store.json"), b"x").unwrap();
        let leftovers: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.ends_with(".tmp"))
            .collect();
        assert!(
            leftovers.is_empty(),
            "temp files left behind: {leftovers:?}"
        );
    }

    /// Regression test for the fixed-`<stem>.tmp` scratch name: two stores
    /// sharing a directory and a file stem but differing in extension both
    /// resolved to the same temp path via `with_extension`.
    #[test]
    fn distinct_stores_sharing_a_stem_do_not_collide() {
        let dir = tempfile::tempdir().unwrap();
        let json = dir.path().join("downloads.json");
        let dat = dir.path().join("downloads.dat");
        write_atomic(&json, b"json-content").unwrap();
        write_atomic(&dat, b"dat-content").unwrap();
        assert_eq!(std::fs::read_to_string(&json).unwrap(), "json-content");
        assert_eq!(std::fs::read_to_string(&dat).unwrap(), "dat-content");
    }

    /// Regression test for the concurrency half of the same bug: many
    /// threads writing the *same* destination must never interleave into a
    /// shared scratch file. Every observed value must be one of the inputs
    /// written whole, never a splice of two.
    #[test]
    fn concurrent_writes_to_one_path_never_tear() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("contended.json");
        let payloads: Vec<Vec<u8>> = (0..8u8)
            .map(|i| vec![b'a' + i; 200 + i as usize * 97])
            .collect();

        std::thread::scope(|scope| {
            for payload in &payloads {
                let path = path.clone();
                scope.spawn(move || {
                    for _ in 0..20 {
                        write_atomic(&path, payload).unwrap();
                    }
                });
            }
        });

        let final_bytes = std::fs::read(&path).unwrap();
        assert!(
            payloads.contains(&final_bytes),
            "observed a torn write of {} bytes that matches no single payload",
            final_bytes.len()
        );

        let leftovers: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.ends_with(".tmp"))
            .collect();
        assert!(
            leftovers.is_empty(),
            "temp files left behind: {leftovers:?}"
        );
    }

    #[test]
    fn corrupt_file_is_quarantined_not_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("store.json");
        std::fs::write(&path, b"{ this is not json").unwrap();

        let value: Vec<String> = read_json_or_default(&path);
        assert!(value.is_empty(), "corrupt file should yield the default");

        let quarantined: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.contains("corrupt-"))
            .collect();
        assert_eq!(
            quarantined.len(),
            1,
            "expected exactly one quarantined file"
        );
    }

    #[test]
    fn old_quarantined_copies_are_retired() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("store.json");
        for n in 0..5 {
            std::fs::write(dir.path().join(format!("store.json.corrupt-{n}")), b"x").unwrap();
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        std::fs::write(dir.path().join("other.json.corrupt-1"), b"x").unwrap();
        prune_quarantine(&path, 2);
        let mut left: Vec<String> = std::fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        left.sort();
        assert_eq!(
            left,
            vec!["other.json.corrupt-1", "store.json.corrupt-3", "store.json.corrupt-4"]
        );
    }

    #[test]
    fn a_byte_order_mark_is_not_corruption() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("store.json");
        std::fs::write(&path, "\u{feff}[\"kept\"]".as_bytes()).unwrap();

        let value: Vec<String> = read_json_or_default(&path);
        assert_eq!(value, vec!["kept".to_string()]);
        assert!(path.exists(), "the file must not be quarantined");
    }

    /// Two stores sharing a stem must not quarantine onto one name — the
    /// `with_extension` bug, where `a.json` and `a.dat` both became
    /// `a.corrupt-<t>` and the second wiped the first's evidence.
    #[test]
    fn quarantining_keeps_each_store_separate() {
        let dir = tempfile::tempdir().unwrap();
        let json = dir.path().join("downloads.json");
        let dat = dir.path().join("downloads.dat");
        std::fs::write(&json, b"{ broken").unwrap();
        std::fs::write(&dat, b"{ also broken").unwrap();

        let _: Vec<String> = read_json_or_default(&json);
        let _: Vec<String> = read_json_or_default(&dat);

        let names: Vec<String> = std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.contains("corrupt-"))
            .collect();
        assert_eq!(names.len(), 2, "quarantined files collided: {names:?}");
        assert!(names
            .iter()
            .any(|n| n.starts_with("downloads.json.corrupt-")));
        assert!(names
            .iter()
            .any(|n| n.starts_with("downloads.dat.corrupt-")));
    }

    /// Same file going corrupt twice within one second must not overwrite
    /// the first quarantine copy either.
    #[test]
    fn a_second_quarantine_in_the_same_second_gets_its_own_name() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("store.json");
        for _ in 0..2 {
            std::fs::write(&path, b"{ broken").unwrap();
            let _: Vec<String> = read_json_or_default(&path);
        }
        let count = std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains("corrupt-"))
            .count();
        assert_eq!(count, 2, "the second quarantine overwrote the first");
    }

    #[test]
    fn missing_file_yields_default_without_quarantining() {
        let dir = tempfile::tempdir().unwrap();
        let value: Vec<String> = read_json_or_default(&dir.path().join("absent.json"));
        assert!(value.is_empty());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn deferred_writes_are_visible_after_flush() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("deferred.json");
        write_json_deferred(&path, &vec!["a".to_string()]);
        Persister::global().flush();
        let back: Vec<String> = read_json_or_default(&path);
        assert_eq!(back, vec!["a".to_string()]);
    }

    /// The deferred path must never publish an older snapshot over a newer
    /// one — the failure mode a naive `spawn_blocking` per write would have.
    #[test]
    fn deferred_writes_to_one_path_keep_the_last_value() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ordered.json");
        for i in 0..200 {
            write_json_deferred(&path, &vec![i.to_string()]);
        }
        Persister::global().flush();
        let back: Vec<String> = read_json_or_default(&path);
        assert_eq!(
            back,
            vec!["199".to_string()],
            "coalescing kept a stale value"
        );
    }

    #[test]
    fn deferred_writes_to_different_paths_all_land() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..25 {
            write_json_deferred(&dir.path().join(format!("s{i}.json")), &vec![i]);
        }
        Persister::global().flush();
        for i in 0..25 {
            let back: Vec<i32> = read_json_or_default(&dir.path().join(format!("s{i}.json")));
            assert_eq!(back, vec![i], "store {i} did not land");
        }
    }

    #[test]
    fn flush_on_an_empty_queue_returns_immediately() {
        Persister::global().flush();
        Persister::global().flush();
    }

    #[test]
    fn round_trips_through_the_json_helper() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("store.json");
        write_json_atomic(&path, &vec!["a".to_string(), "b".to_string()]);
        let back: Vec<String> = read_json_or_default(&path);
        assert_eq!(back, vec!["a".to_string(), "b".to_string()]);
    }
}
