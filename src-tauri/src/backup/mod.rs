//! Everything a person has in this browser, in one encrypted file.
//!
//! The parts already export themselves — bookmarks to HTML, history to JSON —
//! but a person is not their bookmarks: they are their bookmarks *and* their
//! settings, their notes, their reading list, their per-site permissions, the
//! shortcuts on their New Tab page, and the wallpaper behind them. Moving to
//! another machine meant recreating all of that by hand, and any of it that
//! was forgotten was simply gone.
//!
//! ## What is in, and what is out
//!
//! In: the files the profile's own code reads and writes — a few hundred
//! kilobytes of JSON, plus the wallpaper and avatar, plus installed plugins
//! and what they have stored.
//!
//! Out, deliberately:
//!
//! * **`webview2/`** — the engine's own directory: cookies, logged-in
//!   sessions, and caches. Three quarters of a gigabyte, most of it cache,
//!   and the valuable part is encrypted by Windows against the account and
//!   machine that wrote it (DPAPI). Carrying it to another computer would
//!   move a great deal of weight to deliver nothing that could be read there.
//! * **`settings.corrupt-*`** — the salvage copies `atomic_file` leaves
//!   behind when it finds a settings file it cannot parse. Debris, not data.
//!
//! ## The allowlist is the security boundary
//!
//! A restore writes files into the profile directory using names taken from a
//! file that came from somewhere else. That is the classic archive
//! vulnerability — an entry called `..\..\Windows\System32\...` and the
//! extractor helpfully obliges — and the defence here is not a traversal
//! check but `INCLUDED`: an entry whose name is not one this module put in is
//! refused. A name cannot escape a directory it was never allowed to leave.

pub mod archive;
pub mod crypto;

use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use archive::Entry;

/// The profile's own files, by exact name. Anything not on this list is
/// neither backed up nor restored — see the note above about why that is the
/// point rather than an inconvenience.
///
/// Deliberately absent, so the next person to compare this against a profile
/// directory does not have to work out whether each one was a decision or an
/// oversight:
///
/// * `page_index.json` — a derived cache. It is rebuilt by browsing, and it
///   is the largest file in the profile by a wide margin.
/// * `sync_state.json` — describes *this device's* place in a sync folder.
///   Restored onto another machine it would claim that machine is this one.
/// * `plugins/`, `translation-models/`, `site-app-icons/`, `webview2/` —
///   directories rather than files, and all of them either installed code or
///   refetchable caches.
const INCLUDED: &[&str] = &[
    "bookmarks.json",
    "bookmark_folders.json",
    "downloads.json",
    "hidden_lock.json",
    "history.json",
    "newtab_shortcuts.json",
    "permissions.json",
    "saved_articles.json",
    "session.json",
    "settings.json",
    "tab_groups.json",
    // Added late, and every one of them was somebody's data going missing
    // across a restore in silence. A file left off this list is not backed
    // up *and* is not restored, so the omission only shows up on the far
    // side — after the machine it was on is gone.
    //
    // `tab_stashes.json` is the sharpest case: a stash is explicitly the
    // place you put tabs to keep them, and it was the one store a backup
    // did not carry.
    "tab_stashes.json",
    "workspaces.json",
    "annotations.json",
    "notes.json",
    "translation_sites.json",
    "avatar.img",
    "avatar.type",
    "avatar.pos",
    "wallpaper.img",
    "wallpaper.type",
    "wallpaper.pos",
];

/// Directories carried whole, contents and all: installed plugins, their
/// registry, and whatever each has stored for itself.
const INCLUDED_DIRS: &[&str] = &["plugins"];

/// Where the manifest sits inside the archive. Dotted and prefixed so it can
/// never collide with a profile file — and, since it is not in `INCLUDED`, a
/// restore reads it without ever writing it to disk.
const MANIFEST: &str = ".drift-backup.json";

/// What a backup says about itself.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    /// Milliseconds since the epoch. Formatted wherever it is displayed,
    /// rather than being frozen into a string in whatever locale the machine
    /// that wrote it happened to have.
    pub created_at: u64,
    /// The version of Drift that wrote it — for the person reading an error,
    /// not for any decision made here.
    pub app_version: String,
    /// The profile's name at the time, shown before a restore so nobody
    /// overwrites "Work" with "Personal" by opening the wrong file.
    pub profile_name: String,
    pub file_count: usize,
}

/// What a backup of this profile would hold, for the screen that offers to
/// make one. Counted rather than guessed: "back up 41 files (612 KB)" is a
/// sentence somebody can check against what they expect to be there.
#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub files: usize,
    pub bytes: u64,
}

pub fn summary(profile_dir: &Path) -> Summary {
    let mut summary = Summary::default();
    for path in included_paths(profile_dir) {
        if let Ok(meta) = std::fs::metadata(&path) {
            summary.files += 1;
            summary.bytes += meta.len();
        }
    }
    summary
}

/// Every file this profile would put in a backup, as absolute paths.
fn included_paths(profile_dir: &Path) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = INCLUDED
        .iter()
        .map(|name| profile_dir.join(name))
        .filter(|path| path.is_file())
        .collect();
    for dir in INCLUDED_DIRS {
        collect_dir(&profile_dir.join(dir), &mut found);
    }
    found
}

/// Files under a directory, depth first. Symbolic links are not followed:
/// a link inside the plugins directory pointing at something else on the
/// machine would put that something else into the backup.
fn collect_dir(dir: &Path, into: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_symlink() {
            continue;
        }
        if meta.is_dir() {
            collect_dir(&path, into);
        } else if meta.is_file() {
            into.push(path);
        }
    }
}

/// The archive path for a file inside the profile: relative, `/` separated,
/// so a backup written on Windows restores on anything.
fn archive_path(profile_dir: &Path, path: &Path) -> Option<String> {
    let relative = path.strip_prefix(profile_dir).ok()?;
    let mut parts = Vec::new();
    for part in relative.components() {
        match part {
            std::path::Component::Normal(part) => parts.push(part.to_str()?.to_string()),
            _ => return None,
        }
    }
    Some(parts.join("/"))
}

/// Builds the whole file: archive, compressed, encrypted.
pub fn create(profile_dir: &Path, profile_name: &str, password: &str) -> Result<Vec<u8>, String> {
    let paths = included_paths(profile_dir);
    let mut entries = Vec::with_capacity(paths.len() + 1);

    for path in &paths {
        let Some(name) = archive_path(profile_dir, path) else {
            continue;
        };
        let data = std::fs::read(path).map_err(|e| format!("Couldn’t read {name}: {e}"))?;
        entries.push(Entry { path: name, data });
    }

    let manifest = Manifest {
        created_at: now_millis(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        profile_name: profile_name.to_string(),
        file_count: entries.len(),
    };
    entries.insert(
        0,
        Entry {
            path: MANIFEST.to_string(),
            data: serde_json::to_vec(&manifest).map_err(|e| e.to_string())?,
        },
    );

    let packed = archive::pack(&entries)?;
    if packed.len() > archive::MAX_TOTAL_BYTES {
        return Err(format!(
            "This profile is too large to back up ({} MB, over the {} MB limit).",
            packed.len() / 1_000_000,
            archive::MAX_TOTAL_BYTES / 1_000_000
        ));
    }
    crypto::seal(password, &deflate(&packed)?)
}

/// What a restore did, for the screen that has to explain it afterwards.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Restored {
    pub manifest: Manifest,
    pub files: usize,
    /// The directory the replaced profile was moved into, relative to the
    /// profile — named in the UI, because "your old data is at …" is the
    /// difference between a restore and a loss.
    pub rollback: String,
}

/// Reads a backup without changing anything, so the screen can say what is in
/// the file — and whose profile it was, and when — before it is opened over
/// somebody's data.
pub fn inspect(password: &str, file: &[u8]) -> Result<Manifest, String> {
    let entries = archive::unpack(&inflate(&crypto::open(password, file)?)?)?;
    manifest_of(&entries)
}

fn manifest_of(entries: &[Entry]) -> Result<Manifest, String> {
    let entry = entries
        .iter()
        .find(|entry| entry.path == MANIFEST)
        .ok_or_else(|| "That backup is missing its contents list.".to_string())?;
    serde_json::from_slice(&entry.data)
        .map_err(|e| format!("That backup’s contents list can’t be read: {e}"))
}

/// Replaces the profile's data with the backup's.
///
/// The order is the whole design: everything is decrypted, checked and held
/// in memory *before* a single existing file is touched, and what is replaced
/// is moved aside rather than deleted. A restore that fails halfway therefore
/// either has not started or can be undone by hand — which matters, because
/// the alternative is a browser whose profile is now half one person's and
/// half another's.
pub fn restore(profile_dir: &Path, password: &str, file: &[u8]) -> Result<Restored, String> {
    let entries = archive::unpack(&inflate(&crypto::open(password, file)?)?)?;
    let manifest = manifest_of(&entries)?;

    let mut writable = Vec::with_capacity(entries.len());
    for entry in &entries {
        if entry.path == MANIFEST {
            continue;
        }
        let destination = allowed_path(profile_dir, &entry.path)?;
        // A backup is somebody's file, and it carries the plugin registry
        // along with the plugins. Restoring it as it stands would switch on
        // every plugin in it with every permission already granted -- code
        // running, and reading browsing, that the person never saw a
        // confirmation for. They come back installed and off.
        let data = if entry.path == "plugins/registry.json" {
            std::borrow::Cow::Owned(disarm_plugin_registry(&entry.data))
        } else {
            std::borrow::Cow::Borrowed(entry.data.as_slice())
        };
        writable.push((destination, data));
    }

    let rollback_name = format!("replaced-{}", now_millis());
    let rollback = profile_dir.join(&rollback_name);
    std::fs::create_dir_all(&rollback)
        .map_err(|e| format!("Couldn’t make a place for the old data: {e}"))?;

    move_aside(profile_dir, &rollback)?;

    for (destination, data) in &writable {
        // `write_atomic`, not a plain write: these are exactly the files
        // `atomic_file`'s own doc comment describes protecting — a crash or
        // power loss mid-write must not leave one of them truncated, since
        // every store here treats unparseable content as "start empty" and
        // would silently lose the just-restored data for that file.
        crate::atomic_file::write_atomic(destination, data)
            .map_err(|e| format!("Couldn’t write {}: {e}", destination.display()))?;
    }

    Ok(Restored {
        files: writable.len(),
        manifest,
        rollback: rollback_name,
    })
}

/// The plugin registry with every plugin switched off and no permission held.
/// Anything that is not a registry in the expected shape is left alone: the
/// store reading it treats what it cannot parse as empty anyway.
fn disarm_plugin_registry(data: &[u8]) -> Vec<u8> {
    let Ok(mut registry) = serde_json::from_slice::<serde_json::Value>(data) else {
        return data.to_vec();
    };
    let Some(installed) = registry.get_mut("installed").and_then(|v| v.as_array_mut()) else {
        return data.to_vec();
    };
    for plugin in installed {
        if let Some(plugin) = plugin.as_object_mut() {
            plugin.insert("enabled".to_string(), serde_json::Value::Bool(false));
            plugin.insert("grantedPermissions".to_string(), serde_json::json!([]));
        }
    }
    serde_json::to_vec(&registry).unwrap_or_else(|_| data.to_vec())
}

/// Moves the profile's current data into `rollback`, all of it or none.
///
/// Aside, not away: what a restore replaces stays recoverable by hand.
///
/// The "or none" is the part worth the code. A rename can fail at any point —
/// Windows refuses one for a file something else still has open — and giving
/// up halfway would leave the profile with some of its data in a folder and
/// no restore having happened, which is a state nobody asked for and nothing
/// would repair. So every move is remembered, and a failure puts them back.
fn move_aside(profile_dir: &Path, rollback: &Path) -> Result<(), String> {
    let mut moved: Vec<&str> = Vec::new();

    for name in INCLUDED.iter().chain(INCLUDED_DIRS.iter()) {
        let existing = profile_dir.join(name);
        if !existing.exists() {
            continue;
        }
        match std::fs::rename(&existing, rollback.join(name)) {
            Ok(()) => moved.push(name),
            Err(e) => {
                for name in moved {
                    let _ = std::fs::rename(rollback.join(name), profile_dir.join(name));
                }
                let _ = std::fs::remove_dir_all(rollback);
                return Err(format!(
                    "Couldn’t set aside the old {name}, so nothing was changed: {e}"
                ));
            }
        }
    }
    Ok(())
}

/// Where an archive entry may be written, or an error naming what was
/// refused.
///
/// Two independent checks, because this is the line between "a restore" and
/// "a file that writes wherever it likes":
///
/// 1. The name is one this module puts in backups — an exact match in
///    `INCLUDED`, or something under a directory in `INCLUDED_DIRS`.
/// 2. Every component of it is an ordinary name: no `..`, no root, no drive
///    letter, no separator smuggled inside a component.
///
/// Either alone would very likely do. Both is what makes it boring.
fn allowed_path(profile_dir: &Path, name: &str) -> Result<PathBuf, String> {
    let refuse = || format!("That backup holds an unexpected file: “{name}”.");

    let parts: Vec<&str> = name.split('/').collect();
    if parts.iter().any(|part| {
        part.is_empty()
            || *part == "."
            || *part == ".."
            || part.contains('\\')
            || part.contains(':')
    }) {
        return Err(refuse());
    }

    let permitted = match parts.as_slice() {
        [single] => INCLUDED.contains(single),
        [dir, ..] => INCLUDED_DIRS.contains(dir),
        [] => false,
    };
    if !permitted {
        return Err(refuse());
    }

    let destination = parts
        .iter()
        .fold(profile_dir.to_path_buf(), |path, part| path.join(part));
    if !destination.starts_with(profile_dir) {
        return Err(refuse());
    }
    Ok(destination)
}

fn deflate(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    encoder
        .write_all(bytes)
        .and_then(|_| encoder.finish())
        .map_err(|e| format!("Couldn’t compress the backup: {e}"))
}

fn inflate(bytes: &[u8]) -> Result<Vec<u8>, String> {
    // Capped at one byte past the limit, not at the limit itself: `Take`
    // returns EOF instead of an error once its limit is hit, so reading
    // exactly `MAX_TOTAL_BYTES` could never distinguish "the stream was
    // exactly that size" from "the stream was larger and got cut off here" —
    // the silent-truncation bug this replaces. Reading one byte further makes
    // "more bytes than the cap" observable and thus rejectable, rather than
    // handed to `archive::unpack` as if it were the whole, genuine payload.
    let mut out = Vec::new();
    flate2::read::GzDecoder::new(bytes)
        .take(archive::MAX_TOTAL_BYTES as u64 + 1)
        .read_to_end(&mut out)
        .map_err(|e| format!("That backup’s contents can’t be read: {e}"))?;
    if out.len() > archive::MAX_TOTAL_BYTES {
        return Err("That backup is larger than this app will restore.".to_string());
    }
    Ok(out)
}

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PASSWORD: &str = "a decent password";

    /// A profile with something in every shape the backup has to carry: plain
    /// JSON, a binary image, a nested plugin directory.
    fn profile() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let at = dir.path();
        std::fs::write(at.join("bookmarks.json"), br#"[{"url":"https://a"}]"#).unwrap();
        std::fs::write(at.join("settings.json"), br#"{"homepage":"https://b"}"#).unwrap();
        std::fs::write(at.join("history.json"), b"[]").unwrap();
        std::fs::write(at.join("wallpaper.img"), [0xFFu8; 4096]).unwrap();
        std::fs::write(at.join("wallpaper.type"), b"image/png").unwrap();
        std::fs::write(at.join("wallpaper.pos"), b"20 80").unwrap();
        std::fs::create_dir_all(at.join("plugins/reader")).unwrap();
        std::fs::write(at.join("plugins/registry.json"), b"[]").unwrap();
        std::fs::write(at.join("plugins/reader/storage.json"), b"{}").unwrap();
        std::fs::create_dir_all(at.join("webview2/Default")).unwrap();
        std::fs::write(at.join("webview2/Default/Cookies"), [0u8; 2048]).unwrap();
        std::fs::write(at.join("settings.corrupt-123"), b"{").unwrap();
        dir
    }

    #[test]
    fn a_profile_round_trips_through_a_file() {
        let source = profile();
        let file = create(source.path(), "Person 1", PASSWORD).unwrap();

        let target = tempfile::tempdir().unwrap();
        let restored = restore(target.path(), PASSWORD, &file).unwrap();

        assert_eq!(restored.manifest.profile_name, "Person 1");
        assert_eq!(
            std::fs::read(target.path().join("bookmarks.json")).unwrap(),
            br#"[{"url":"https://a"}]"#
        );
        assert_eq!(
            std::fs::read(target.path().join("wallpaper.img"))
                .unwrap()
                .len(),
            4096
        );
        assert_eq!(
            std::fs::read(target.path().join("wallpaper.pos")).unwrap(),
            b"20 80"
        );
        assert_eq!(
            std::fs::read(target.path().join("plugins/reader/storage.json")).unwrap(),
            b"{}"
        );
    }

    /// The weight, and the debris, stay where they are. This is what keeps a
    /// backup a few hundred kilobytes instead of most of a gigabyte.
    #[test]
    fn the_engines_own_data_is_left_behind() {
        let source = profile();
        let file = create(source.path(), "Person 1", PASSWORD).unwrap();
        let target = tempfile::tempdir().unwrap();
        restore(target.path(), PASSWORD, &file).unwrap();

        assert!(!target.path().join("webview2").exists());
        assert!(!target.path().join("settings.corrupt-123").exists());
    }

    /// "Replace" has to mean replace — a restore that left the old bookmarks
    /// merged in would be neither the old profile nor the new one.
    #[test]
    fn restoring_replaces_what_was_there_and_keeps_it_for_rollback() {
        let source = profile();
        let file = create(source.path(), "Person 1", PASSWORD).unwrap();

        let target = profile();
        std::fs::write(target.path().join("bookmarks.json"), b"[]").unwrap();
        std::fs::write(target.path().join("notes-of-mine.txt"), b"untouched").unwrap();

        let restored = restore(target.path(), PASSWORD, &file).unwrap();

        assert_eq!(
            std::fs::read(target.path().join("bookmarks.json")).unwrap(),
            br#"[{"url":"https://a"}]"#
        );
        let rollback = target.path().join(&restored.rollback);
        assert_eq!(
            std::fs::read(rollback.join("bookmarks.json")).unwrap(),
            b"[]"
        );
        assert!(rollback.join("plugins/reader/storage.json").is_file());
        assert_eq!(
            std::fs::read(target.path().join("notes-of-mine.txt")).unwrap(),
            b"untouched"
        );
    }

    #[test]
    fn the_wrong_password_changes_nothing() {
        let source = profile();
        let file = create(source.path(), "Person 1", PASSWORD).unwrap();
        let target = profile();
        std::fs::write(target.path().join("bookmarks.json"), b"[]").unwrap();

        assert!(restore(target.path(), "not the password", &file).is_err());
        assert_eq!(
            std::fs::read(target.path().join("bookmarks.json")).unwrap(),
            b"[]"
        );
        let leftovers = std::fs::read_dir(target.path())
            .unwrap()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().starts_with("replaced-"));
        assert!(!leftovers);
    }

    /// A rename can fail at any point — most often on Windows, where one is
    /// refused for a file something else still has open. Half a profile in a
    /// rollback folder and no restore performed is the outcome worth writing
    /// code to prevent, so what was moved before the failure goes back.
    ///
    /// The failure is provoked with a non-empty directory sitting where
    /// `plugins` is about to be moved: renaming onto one of those is refused
    /// by every platform, which makes this a real test rather than one that
    /// passes because nothing went wrong.
    #[test]
    fn a_move_that_fails_partway_puts_everything_back() {
        let target = profile();
        let rollback = target.path().join("replaced-now");
        std::fs::create_dir_all(rollback.join("plugins/already-here")).unwrap();
        std::fs::write(rollback.join("plugins/already-here/file"), b"in the way").unwrap();

        let err = move_aside(target.path(), &rollback).unwrap_err();
        assert!(err.contains("nothing was changed"), "{err}");

        for name in [
            "bookmarks.json",
            "settings.json",
            "history.json",
            "wallpaper.img",
        ] {
            assert!(target.path().join(name).is_file(), "{name} was left behind");
        }
        assert!(target.path().join("plugins/registry.json").is_file());
    }

    /// The ordinary path of the same function: everything goes, and it is all
    /// recoverable.
    #[test]
    fn moving_aside_leaves_the_profile_empty_and_the_rollback_full() {
        let target = profile();
        let rollback = target.path().join("replaced-now");
        std::fs::create_dir_all(&rollback).unwrap();

        move_aside(target.path(), &rollback).unwrap();

        assert!(!target.path().join("bookmarks.json").exists());
        assert!(!target.path().join("plugins").exists());
        assert!(rollback.join("bookmarks.json").is_file());
        assert!(rollback.join("plugins/reader/storage.json").is_file());
        assert!(target.path().join("webview2/Default/Cookies").is_file());
    }

    /// The whole reason for the allowlist. A crafted archive must not be able
    /// to write outside the profile — or anywhere inside it that the browser
    /// didn't put there.
    #[test]
    fn restored_plugins_come_back_off_and_holding_nothing() {
        let registry = br#"{"installed":[
            {"manifest":{"id":"a"},"enabled":true,"grantedPermissions":["tabs","history_read"]},
            {"manifest":{"id":"b"},"enabled":false,"grantedPermissions":[]}
        ]}"#;
        let after: serde_json::Value =
            serde_json::from_slice(&disarm_plugin_registry(registry)).unwrap();
        for plugin in after["installed"].as_array().unwrap() {
            assert_eq!(plugin["enabled"], false);
            assert_eq!(plugin["grantedPermissions"], serde_json::json!([]));
        }
        // The manifest itself is untouched.
        assert_eq!(after["installed"][0]["manifest"]["id"], "a");
        // Not a registry: left exactly as it was.
        assert_eq!(disarm_plugin_registry(b"[]"), b"[]".to_vec());
        assert_eq!(disarm_plugin_registry(b"not json"), b"not json".to_vec());
    }

    #[test]
    fn a_crafted_name_cannot_escape_the_profile() {
        let dir = tempfile::tempdir().unwrap();
        for name in [
            "../../evil.json",
            "..\\..\\evil.json",
            "/etc/passwd",
            "C:/Windows/System32/drivers/etc/hosts",
            "plugins/../../evil.json",
            "webview2/Default/Cookies",
            "settings.json/../../evil.json",
            "autostart.json",
            "",
        ] {
            assert!(
                allowed_path(dir.path(), name).is_err(),
                "allowed the name {name:?}"
            );
        }

        assert!(allowed_path(dir.path(), "bookmarks.json").is_ok());
        assert!(allowed_path(dir.path(), "plugins/reader/storage.json").is_ok());
    }

    /// An archive carrying an unexpected name is refused *before* anything is
    /// written, so a hostile file cannot get a partial restore out of the
    /// files it named correctly.
    #[test]
    fn a_hostile_archive_is_refused_before_a_single_file_is_touched() {
        let packed = archive::pack(&[
            Entry {
                path: MANIFEST.to_string(),
                data: serde_json::to_vec(&Manifest {
                    created_at: 0,
                    app_version: "0.1.0".into(),
                    profile_name: "Person 1".into(),
                    file_count: 2,
                })
                .unwrap(),
            },
            Entry {
                path: "bookmarks.json".to_string(),
                data: b"[]".to_vec(),
            },
            Entry {
                path: "../../evil.json".to_string(),
                data: b"owned".to_vec(),
            },
        ])
        .unwrap();
        let file = crypto::seal(PASSWORD, &deflate(&packed).unwrap()).unwrap();

        let target = tempfile::tempdir().unwrap();
        let err = restore(target.path(), PASSWORD, &file).unwrap_err();
        assert!(err.contains("unexpected file"), "{err}");
        assert!(!target.path().join("bookmarks.json").exists());
        assert!(!target.path().parent().unwrap().join("evil.json").exists());
    }

    #[test]
    fn a_backup_with_no_contents_list_is_not_a_backup() {
        let packed = archive::pack(&[Entry {
            path: "bookmarks.json".to_string(),
            data: b"[]".to_vec(),
        }])
        .unwrap();
        let file = crypto::seal(PASSWORD, &deflate(&packed).unwrap()).unwrap();
        let err = inspect(PASSWORD, &file).unwrap_err();
        assert!(err.contains("contents list"), "{err}");
    }

    /// Reading a backup before restoring it is what lets the screen say
    /// "Person 1, made yesterday, 9 files" — and it must not touch anything.
    #[test]
    fn inspecting_says_what_is_inside_without_opening_it_over_anything() {
        let source = profile();
        let file = create(source.path(), "Work", PASSWORD).unwrap();
        let manifest = inspect(PASSWORD, &file).unwrap();

        assert_eq!(manifest.profile_name, "Work");
        assert_eq!(manifest.file_count, 8);
        assert!(manifest.created_at > 0);
        assert!(inspect("wrong password", &file).is_err());
    }

    #[test]
    fn the_summary_counts_what_would_travel() {
        let source = profile();
        let summary = summary(source.path());
        assert_eq!(summary.files, 8);
        assert!(summary.bytes > 4096 && summary.bytes < 8192);
    }

    /// A backup is mostly JSON, and a wallpaper is already compressed. The
    /// point of the check is that compression happens at all — an encrypted
    /// blob is opaque, so a mistake here would never be visible otherwise.
    #[test]
    fn the_archive_is_compressed_before_it_is_encrypted() {
        let plain = vec![b'{'; 200_000];
        let squeezed = deflate(&plain).unwrap();
        assert!(squeezed.len() < plain.len() / 10);
        assert_eq!(inflate(&squeezed).unwrap(), plain);
    }
}
