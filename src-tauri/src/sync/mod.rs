//! Keeping bookmarks and history the same on more than one machine.
//!
//! The merge itself is [`merge`]; this module is everything around it — where
//! the files live, what this device is called, when a sync runs, and how the
//! result is written back into the stores the rest of the browser reads.
//!
//! ## A folder, and one file per device
//!
//! The transport is a directory: whatever the person points the setting at,
//! usually one that Dropbox, OneDrive or Syncthing is already replicating.
//! Inside it, `drift-sync/v1/<device-id>.dsync` — and the rule that makes the
//! whole thing work is that **a device writes only its own file, and reads
//! everyone else's**.
//!
//! Nothing is ever written by two machines at once, so there is no locking,
//! no partial write to recover from, and no conflict for the *file system* to
//! resolve — which matters because the file system here is a cloud client
//! that resolves conflicts by renaming one copy "file (conflicted copy).json"
//! and hoping someone notices. All genuine conflicts are resolved in
//! `merge.rs`, where they can be resolved on their merits. A shared file
//! would have moved that decision into whichever client happened to upload
//! second.
//!
//! It also degrades well: a device whose file is missing, truncated, or
//! written by a newer version is skipped, and the rest still merge.
//!
//! ## What is carried
//!
//! Bookmarks, bookmark folders and history. Not settings — window sizes and
//! download directories describe a machine rather than a person, and the
//! first thing a settings sync does is propagate a path that doesn't exist on
//! the other computer. Not cookies or sessions, for the reason `backup`
//! already gives: they are encrypted against the machine that wrote them.
//!
//! ## Encryption is optional, and off by default
//!
//! A sync folder inside a cloud drive means this data is on someone else's
//! computer. With a passphrase set, each device file is sealed with the same
//! Argon2id + ChaCha20-Poly1305 construction as `backup::crypto` — so the
//! provider holds ciphertext. Without one, the files are plain JSON, which is
//! the right default for a folder on a NAS or a Syncthing share between one
//! person's own machines, and the wrong one for Dropbox. The setting says so.
//!
//! Every device must use the same passphrase: a file that cannot be opened is
//! skipped like any other unreadable one, so a mistyped passphrase would
//! otherwise look like a device that has not synced yet rather than a
//! mistake. That is why `SyncReport` carries `unreadable` separately from
//! `peers` and the panel shows it — it is the only thing that makes the
//! difference visible.
//!
//! ## When it runs
//!
//! On demand from the settings panel, and on an interval while the app is
//! open (`spawn_interval`). Not on every bookmark change: the transport is a
//! cloud-synced folder, and rewriting a file on every star click would make
//! this the noisiest thing on the machine for no benefit — a sync a few
//! minutes later carries exactly the same result.

pub mod merge;

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::bookmarks::folders::BookmarkFoldersState;
use crate::bookmarks::storage::BookmarksState;
use crate::history::storage::HistoryState;

/// History has no length limit, so a merge keeps everything it is given.
const HISTORY_UNLIMITED: usize = usize::MAX;
use crate::settings::storage::SettingsState;
use merge::{derive_tombstones, DevicePayload, Snapshot, Tombstones};

/// Bumped only for a change that an older build could not read correctly.
/// Files carrying anything else are skipped rather than guessed at.
const PAYLOAD_VERSION: u32 = 1;

/// Under the folder the person chose, so pointing sync at a directory that
/// already holds their own files doesn't scatter ours among them.
const SUBDIR: [&str; 2] = ["drift-sync", "v1"];

const EXTENSION: &str = "dsync";

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// This device's identity and what it last published.
///
/// Persisted next to the profile's other JSON, never in the sync folder: it
/// describes *this* machine, and a device that copied someone else's would
/// overwrite their file.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct PersistedState {
    device_id: String,
    /// The state as this device last published it. The only purpose is
    /// `derive_tombstones` — see there for why a comparison stands in for a
    /// record of every deletion.
    published: Snapshot,
    tombstones: Tombstones,
    last_sync_at: i64,
}

pub struct SyncState {
    inner: Mutex<PersistedState>,
    file_path: PathBuf,
    /// Held across a whole sync so an interval tick and a button press can't
    /// interleave — two merges writing the same device file would each
    /// publish a state derived from a snapshot the other had already moved.
    running: Mutex<()>,
}

/// A device id that no other machine will pick. Random rather than derived
/// from the hostname: two fresh Windows installs can share a hostname, and
/// two devices sharing an id means each silently overwrites the other's file.
fn new_device_id() -> String {
    let mut bytes = [0u8; 8];
    if getrandom::getrandom(&mut bytes).is_err() {
        bytes = (now_ms() as u64).to_le_bytes();
    }
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// What this machine is called in the settings panel's device list. Purely
/// cosmetic — nothing is matched on it.
fn device_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "This device".into())
}

impl SyncState {
    pub fn load(data_dir: PathBuf) -> Self {
        let file_path = data_dir.join("sync_state.json");
        let mut state: PersistedState = crate::atomic_file::read_json_or_default(&file_path);
        if state.device_id.is_empty() {
            state.device_id = new_device_id();
            crate::atomic_file::write_json_atomic(&file_path, &state);
        }
        SyncState {
            inner: Mutex::new(state),
            file_path,
            running: Mutex::new(()),
        }
    }

    fn save(&self, state: &PersistedState) {
        crate::atomic_file::write_json_atomic(&self.file_path, state);
    }

    pub fn last_sync_at(&self) -> i64 {
        self.inner.lock().last_sync_at
    }

    pub fn device_id(&self) -> String {
        self.inner.lock().device_id.clone()
    }
}

/// The outcome of one sync, as the settings panel shows it.
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncReport {
    pub at: i64,
    /// Other devices whose file was found *and* could be read.
    pub peers: usize,
    /// Files present but unreadable — a wrong passphrase, a newer version, a
    /// half-written file. Reported rather than hidden, because "3 devices, 1
    /// unreadable" is the difference between working and silently not.
    pub unreadable: usize,
    pub bookmarks_added: usize,
    pub bookmarks_removed: usize,
    pub folders_added: usize,
    pub history_added: usize,
}

fn sync_dir(root: &str) -> PathBuf {
    let mut path = PathBuf::from(root);
    for part in SUBDIR {
        path.push(part);
    }
    path
}

/// Largest peer file this will read. The sync folder is explicitly a
/// shared/cloud-replicated location another party can write to — anyone with
/// write access to it (another device, or anyone sharing that Dropbox/
/// OneDrive/Syncthing folder) could otherwise drop an arbitrarily large
/// `.dsync` file and have it read fully into memory on every sync cycle,
/// including the periodic background one, before `decode` gets a chance to
/// reject it. A real device's payload is bookmarks/history/settings JSON,
/// nowhere near this size.
const MAX_PEER_FILE_BYTES: u64 = 64 * 1024 * 1024;

/// Reads every device file except this one.
///
/// A file that cannot be read is counted and skipped, never fatal: one
/// device mid-upload, or written by a build that is ahead of this one, must
/// not stop the others from merging.
fn read_peers(dir: &Path, own_id: &str, passphrase: &str) -> (Vec<DevicePayload>, usize) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return (Vec::new(), 0);
    };

    let mut payloads = Vec::new();
    let mut unreadable = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some(EXTENSION) {
            continue;
        }
        if path.file_stem().and_then(|s| s.to_str()) == Some(own_id) {
            continue;
        }
        match entry.metadata() {
            Ok(meta) if meta.len() <= MAX_PEER_FILE_BYTES => {}
            _ => {
                unreadable += 1;
                continue;
            }
        }
        let Ok(bytes) = std::fs::read(&path) else {
            unreadable += 1;
            continue;
        };
        match decode(&bytes, passphrase) {
            Some(payload) if payload.version == PAYLOAD_VERSION => payloads.push(payload),
            _ => unreadable += 1,
        }
    }
    (payloads, unreadable)
}

/// Sealed if a passphrase is set, plain JSON otherwise.
fn encode(payload: &DevicePayload, passphrase: &str) -> Result<Vec<u8>, String> {
    let json = serde_json::to_vec(payload).map_err(|e| e.to_string())?;
    if passphrase.is_empty() {
        return Ok(json);
    }
    crate::backup::crypto::seal(passphrase, &json)
}

/// Which of the two forms a file is in is read off the bytes rather than the
/// setting: a passphrase turned on while one device is offline leaves both
/// forms in the folder for a while, and both should still be read.
fn decode(bytes: &[u8], passphrase: &str) -> Option<DevicePayload> {
    if bytes.starts_with(b"DRIFTBAK") {
        if passphrase.is_empty() {
            return None;
        }
        let plain = crate::backup::crypto::open(passphrase, bytes).ok()?;
        return serde_json::from_slice(&plain).ok();
    }
    serde_json::from_slice(bytes).ok()
}

/// Everything sync carries, as this machine currently has it.
fn local_snapshot(app: &AppHandle) -> Snapshot {
    Snapshot {
        bookmarks: app.state::<BookmarksState>().list(),
        folders: app.state::<BookmarkFoldersState>().list(),
        history: app.state::<HistoryState>().entries.lock().clone(),
    }
}

/// Runs one sync: derive what was deleted here, read every other device,
/// merge, write the result back locally, and publish it.
///
/// Errors only for things the person can act on — no folder set, a folder
/// that cannot be created or written. An unreadable *peer* is not an error;
/// it is a number in the report.
pub fn run_sync(app: &AppHandle) -> Result<SyncReport, String> {
    let sync_state = app.state::<SyncState>();
    let _guard = sync_state.running.lock();

    let (folder, passphrase) = {
        let settings_state = app.state::<SettingsState>();
        let settings = settings_state.settings.lock();
        (
            settings.sync_folder.clone(),
            settings.sync_passphrase.clone(),
        )
    };
    if folder.trim().is_empty() {
        return Err("Choose a folder to sync through first.".into());
    }

    let dir = sync_dir(folder.trim());
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("That sync folder can't be written to: {e}"))?;

    let (device_id, previously_published, mut tombstones) = {
        let state = sync_state.inner.lock();
        (
            state.device_id.clone(),
            state.published.clone(),
            state.tombstones.clone(),
        )
    };

    // Hidden bookmarks and private folders stay on this machine when they are
    // behind a password but the file would go out as plain JSON: the password
    // was given to the person, not to whoever holds the sync folder. With a
    // sync passphrase the file is sealed, so they travel as everything else
    // does; with no hidden-bookmarks password, "hidden" only means off the bar.
    let withhold_hidden =
        passphrase.is_empty() && app.state::<crate::bookmarks::lock::HiddenLockState>().is_set();
    let public = |snapshot: &Snapshot| {
        if withhold_hidden {
            without_hidden(snapshot)
        } else {
            snapshot.clone()
        }
    };

    let now = now_ms();
    let current_full = local_snapshot(app);
    let current = public(&current_full);
    // Compared like with like: a state published while sealed holds hidden
    // records, and comparing it to a plain-mode `current` would read every
    // one of them as deleted and tell the other devices to drop them.
    let previously_published = public(&previously_published);
    tombstones.absorb_derived(&previously_published, &current, now);
    tombstones.prune(now);

    let (mut peers, unreadable) = read_peers(&dir, &device_id, &passphrase);
    // What another device's file says is not trusted further than what a file
    // the person imports by hand would be. Without a passphrase nothing proves
    // who wrote it -- anyone with write access to the shared folder can -- and
    // a planted `javascript:` bookmark called "Gmail" runs script in the page
    // it is clicked on. History is only ever web addresses.
    //
    // Bookmarks are filtered even when a passphrase is set: `decode` still
    // reads a plain-JSON file then (a device that has not seen the passphrase
    // yet), so a planted unsealed file reaches this point either way.
    for peer in &mut peers {
        peer.snapshot
            .history
            .retain(|entry| crate::url_policy::is_web_content(&entry.url));
        peer.snapshot
            .bookmarks
            .retain(|bookmark| crate::url_policy::is_navigable(&bookmark.url));
    }
    if withhold_hidden {
        for peer in &mut peers {
            peer.snapshot = without_hidden(&peer.snapshot);
        }
    }
    let (merged, tombstones, stats) = merge::merge(&current, &tombstones, &peers, HISTORY_UNLIMITED);

    let latest_full = local_snapshot(app);
    let latest = public(&latest_full);
    let (merged, tombstones) = if same_snapshot(&latest, &current) {
        (merged, tombstones)
    } else {
        let carrying = DevicePayload {
            version: PAYLOAD_VERSION,
            device_id: device_id.clone(),
            device_name: String::new(),
            updated_at: now,
            snapshot: merged,
            tombstones: tombstones.clone(),
        };
        let (merged, tombstones, _) = merge::merge(
            &latest,
            &tombstones,
            std::slice::from_ref(&carrying),
            HISTORY_UNLIMITED,
        );
        (merged, tombstones)
    };

    // What this machine holds afterwards: the merged state, and the hidden
    // records that were never part of it put back untouched.
    let local_result = if withhold_hidden {
        with_hidden_from(&merged, &latest_full)
    } else {
        merged.clone()
    };
    apply(app, &local_result, &latest_full);

    let payload = DevicePayload {
        version: PAYLOAD_VERSION,
        device_id: device_id.clone(),
        device_name: device_name(),
        updated_at: now,
        snapshot: merged.clone(),
        tombstones: tombstones.clone(),
    };
    let bytes = encode(&payload, &passphrase)?;
    crate::atomic_file::write_atomic(&dir.join(format!("{device_id}.{EXTENSION}")), &bytes)
        .map_err(|e| format!("Couldn't write to the sync folder: {e}"))?;

    {
        let mut state = sync_state.inner.lock();
        state.published = merged;
        state.tombstones = tombstones;
        state.last_sync_at = now;
        sync_state.save(&state);
    }

    let report = SyncReport {
        at: now,
        peers: peers.len(),
        unreadable,
        bookmarks_added: stats.bookmarks_added,
        bookmarks_removed: stats.bookmarks_removed,
        folders_added: stats.folders_added,
        history_added: stats.history_added,
    };
    let _ = app.emit("sync-finished", &report);
    Ok(report)
}

/// Writes the merged state into the stores, and tells the windows that read
/// them to reload.
///
/// Each store is only touched if the merge actually changed it: an
/// unnecessary write is an unnecessary change event, and a bookmarks bar
/// that re-renders every few minutes for nothing is a visible tic.
fn apply(app: &AppHandle, merged: &Snapshot, before: &Snapshot) {
    if !same_bookmarks(&merged.bookmarks, &before.bookmarks) {
        app.state::<BookmarksState>()
            .replace_all(merged.bookmarks.clone());
        // Through `broadcast`, which leaves hidden bookmarks out while the
        // lock is closed: emitting the raw list put them on the bar.
        crate::commands::bookmarks::broadcast(app);
    }
    if !same_folders(&merged.folders, &before.folders) {
        app.state::<BookmarkFoldersState>()
            .replace_all(merged.folders.clone());
        let _ = app.emit("bookmark-folders-changed", ());
    }
    if !same_history(&merged.history, &before.history) {
        app.state::<HistoryState>()
            .replace_all(merged.history.clone());
        let _ = app.emit("history-changed", ());
    }
}

/// `snapshot` without the hidden bookmarks, the private folders, and anything
/// filed in one (the commands keep those hidden too; checked here as well so a
/// record that slipped the invariant is still not published).
fn without_hidden(snapshot: &Snapshot) -> Snapshot {
    let private: std::collections::HashSet<&str> = snapshot
        .folders
        .iter()
        .filter(|f| f.hidden)
        .map(|f| f.id.as_str())
        .collect();
    Snapshot {
        bookmarks: snapshot
            .bookmarks
            .iter()
            .filter(|b| !b.hidden && !b.folder_id.as_deref().is_some_and(|id| private.contains(id)))
            .cloned()
            .collect(),
        folders: snapshot.folders.iter().filter(|f| !f.hidden).cloned().collect(),
        history: snapshot.history.clone(),
    }
}

/// `merged` with `local`'s hidden records added back, in the order the merge
/// itself sorts (creation time, then id) so the result is stable from one
/// sync to the next.
fn with_hidden_from(merged: &Snapshot, local: &Snapshot) -> Snapshot {
    let kept = without_hidden(local);
    let kept_bookmarks: std::collections::HashSet<&str> =
        kept.bookmarks.iter().map(|b| b.id.as_str()).collect();
    let kept_folders: std::collections::HashSet<&str> =
        kept.folders.iter().map(|f| f.id.as_str()).collect();
    let in_merge_bookmarks: std::collections::HashSet<&str> =
        merged.bookmarks.iter().map(|b| b.id.as_str()).collect();
    let in_merge_folders: std::collections::HashSet<&str> =
        merged.folders.iter().map(|f| f.id.as_str()).collect();

    let mut out = merged.clone();
    out.bookmarks.extend(
        local
            .bookmarks
            .iter()
            .filter(|b| !kept_bookmarks.contains(b.id.as_str()) && !in_merge_bookmarks.contains(b.id.as_str()))
            .cloned(),
    );
    out.folders.extend(
        local
            .folders
            .iter()
            .filter(|f| !kept_folders.contains(f.id.as_str()) && !in_merge_folders.contains(f.id.as_str()))
            .cloned(),
    );
    out.bookmarks
        .sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));
    out.folders
        .sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));
    out
}

/// Whether the local stores are still exactly as they were when the sync
/// started. Cheap, and the common case — nothing happened in that window.
fn same_snapshot(a: &Snapshot, b: &Snapshot) -> bool {
    same_bookmarks(&a.bookmarks, &b.bookmarks)
        && same_folders(&a.folders, &b.folders)
        && same_history(&a.history, &b.history)
}

fn same_bookmarks(
    a: &[crate::bookmarks::storage::Bookmark],
    b: &[crate::bookmarks::storage::Bookmark],
) -> bool {
    a.len() == b.len()
        && a.iter().zip(b).all(|(x, y)| {
            x.id == y.id
                && x.folder_id == y.folder_id
                && x.hidden == y.hidden
                && x.title == y.title
                && x.url == y.url
        })
}

/// Compares by the visit's natural key rather than the whole entry: a title
/// that differs only because one device saw the page mid-load is not a
/// change worth rewriting the file for.
fn same_history(
    a: &[crate::history::storage::HistoryEntry],
    b: &[crate::history::storage::HistoryEntry],
) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut theirs: std::collections::HashSet<String> = b.iter().map(merge::visit_key).collect();
    a.iter()
        .all(|entry| theirs.remove(&merge::visit_key(entry)))
}

fn same_folders(
    a: &[crate::bookmarks::folders::Folder],
    b: &[crate::bookmarks::folders::Folder],
) -> bool {
    a.len() == b.len()
        && a.iter()
            .zip(b)
            .all(|(x, y)| x.id == y.id && x.name == y.name && x.hidden == y.hidden)
}

impl Tombstones {
    /// Folds in the deletions implied by what this device has now versus
    /// what it last published. Separate from `derive_tombstones` so the
    /// derivation stays a pure function that tests can call directly.
    fn absorb_derived(&mut self, published: &Snapshot, current: &Snapshot, now: i64) {
        let derived = derive_tombstones(published, current, now);
        for (id, at) in derived.bookmarks {
            self.bookmarks.insert(id, at);
        }
        for (id, at) in derived.folders {
            self.folders.insert(id, at);
        }
        for (key, at) in derived.history {
            self.history.insert(key, at);
        }
    }
}

/// Syncs on an interval for as long as the app is running.
///
/// One task for the process, started at setup, that re-reads the settings
/// every tick rather than capturing them: turning sync on, off, or changing
/// the interval takes effect without a restart, and a disabled sync costs a
/// wakeup a minute and nothing else.
pub fn spawn_interval(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(60)).await;

            let (enabled, interval_minutes) = {
                let Some(settings_state) = app.try_state::<SettingsState>() else {
                    continue;
                };
                let settings = settings_state.settings.lock();
                (
                    settings.sync_enabled && !settings.sync_folder.trim().is_empty(),
                    settings.sync_interval_minutes.max(1),
                )
            };
            if !enabled {
                continue;
            }

            let Some(sync_state) = app.try_state::<SyncState>() else {
                continue;
            };
            let due_at = sync_state.last_sync_at() + (interval_minutes as i64) * 60_000;
            if now_ms() < due_at {
                continue;
            }

            let handle = app.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || match run_sync(&handle) {
                Ok(report) => log::info!(
                    "sync: {} peers, +{} bookmarks, +{} visits",
                    report.peers,
                    report.bookmarks_added,
                    report.history_added
                ),
                Err(error) => log::warn!("sync failed: {error}"),
            })
            .await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn payload() -> DevicePayload {
        DevicePayload {
            version: PAYLOAD_VERSION,
            device_id: "abc123".into(),
            device_name: "Desk".into(),
            updated_at: 1_760_000_000_000,
            snapshot: Snapshot::default(),
            tombstones: Tombstones::default(),
        }
    }

    #[test]
    fn a_plain_file_round_trips() {
        let bytes = encode(&payload(), "").unwrap();
        assert_eq!(decode(&bytes, "").unwrap().device_id, "abc123");
    }

    #[test]
    fn a_sealed_file_round_trips_and_is_not_readable_plaintext() {
        let bytes = encode(&payload(), "correct horse battery").unwrap();

        assert!(
            !bytes.starts_with(b"{"),
            "the device id must not be sitting in the clear"
        );
        assert_eq!(
            decode(&bytes, "correct horse battery").unwrap().device_id,
            "abc123"
        );
    }

    #[test]
    fn a_sealed_file_is_skipped_rather_than_guessed_at() {
        let bytes = encode(&payload(), "the right one").unwrap();

        assert!(decode(&bytes, "the wrong one").is_none());
        assert!(decode(&bytes, "").is_none());
    }

    #[test]
    fn the_form_is_read_off_the_bytes_not_the_setting() {
        let plain = encode(&payload(), "").unwrap();
        assert!(decode(&plain, "a passphrase this file was not sealed with").is_some());
    }

    #[test]
    fn rubbish_is_skipped_rather_than_panicking() {
        assert!(decode(b"", "").is_none());
        assert!(decode(b"{\"half a fi", "").is_none());
    }

    fn bookmark(id: &str, created: i64, hidden: bool, folder: Option<&str>) -> crate::bookmarks::storage::Bookmark {
        crate::bookmarks::storage::Bookmark {
            id: id.into(),
            url: format!("https://{id}.example/"),
            title: id.into(),
            created_at: created,
            hidden,
            folder_id: folder.map(str::to_string),
            updated_at: None,
        }
    }

    fn folder(id: &str, created: i64, hidden: bool) -> crate::bookmarks::folders::Folder {
        crate::bookmarks::folders::Folder {
            id: id.into(),
            name: id.into(),
            created_at: created,
            hidden,
            updated_at: None,
        }
    }

    #[test]
    fn what_is_published_without_a_passphrase_leaves_out_everything_private() {
        let snapshot = Snapshot {
            bookmarks: vec![
                bookmark("open", 1, false, None),
                bookmark("hidden", 2, true, None),
                bookmark("in-private-folder", 3, false, Some("secret")),
                bookmark("in-open-folder", 4, false, Some("work")),
            ],
            folders: vec![folder("work", 1, false), folder("secret", 2, true)],
            history: vec![],
        };
        let shown = without_hidden(&snapshot);
        let ids: Vec<&str> = shown.bookmarks.iter().map(|b| b.id.as_str()).collect();
        assert_eq!(ids, ["open", "in-open-folder"]);
        let folders: Vec<&str> = shown.folders.iter().map(|f| f.id.as_str()).collect();
        assert_eq!(folders, ["work"]);
    }

    #[test]
    fn the_hidden_records_come_back_untouched_after_a_merge() {
        let local = Snapshot {
            bookmarks: vec![bookmark("open", 1, false, None), bookmark("hidden", 2, true, None)],
            folders: vec![folder("secret", 1, true)],
            history: vec![],
        };
        // The merge saw only the public part and brought one bookmark from a peer.
        let merged = Snapshot {
            bookmarks: vec![bookmark("open", 1, false, None), bookmark("from-peer", 5, false, None)],
            folders: vec![],
            history: vec![],
        };
        let result = with_hidden_from(&merged, &local);
        let ids: Vec<&str> = result.bookmarks.iter().map(|b| b.id.as_str()).collect();
        assert_eq!(ids, ["open", "hidden", "from-peer"]);
        assert_eq!(result.folders.len(), 1);
        assert!(result.folders[0].hidden);
        // Doing it twice changes nothing, so the stores are not rewritten each cycle.
        let again = with_hidden_from(&result, &local);
        assert_eq!(again.bookmarks.len(), 3);
    }

    #[test]
    fn two_devices_do_not_pick_the_same_id() {
        assert_ne!(new_device_id(), new_device_id());
    }

    #[test]
    fn the_folder_layout_is_namespaced_under_what_the_user_chose() {
        let dir = sync_dir(r"C:\Users\someone\Dropbox");
        assert!(dir.ends_with(r"drift-sync\v1") || dir.ends_with("drift-sync/v1"));
    }
}
