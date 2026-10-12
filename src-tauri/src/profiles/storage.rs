use parking_lot::Mutex;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: String,
    pub name: String,
    /// Hex color for the avatar dot in the profile switcher — same
    /// generated-palette idea as `TabSystemContext.tsx`'s `GROUP_COLORS`.
    pub color: String,
}

#[derive(Serialize, Deserialize)]
struct StoredProfiles {
    profiles: Vec<Profile>,
    active_id: String,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

const DEFAULT_COLORS: [&str; 5] = ["#5b8cff", "#8b5cf6", "#22c55e", "#f59e0b", "#ef4b4b"];

/// Every profile's *own* data (history, bookmarks, downloads, permissions,
/// settings, and WebView2's own cookie/cache storage) lives under
/// `profiles/<id>/` in the app config dir — this file (`profiles.json`, at
/// the top level, shared across all profiles) just tracks the list and
/// which one is currently active. See `lib.rs`'s `setup()`, which reads
/// `active_id` once at startup to decide which subdirectory every other
/// piece of state loads from.
pub struct ProfilesState {
    profiles: Mutex<Vec<Profile>>,
    active_id: Mutex<String>,
    file_path: PathBuf,
}

impl ProfilesState {
    pub fn load(root_dir: PathBuf) -> Self {
        let file_path = root_dir.join("profiles.json");
        let stored: Option<StoredProfiles> = crate::atomic_file::read_json_or_default(&file_path);

        let (profiles, active_id) = match stored {
            Some(s) if !s.profiles.is_empty() => {
                let active_id = if s.profiles.iter().any(|p| p.id == s.active_id) {
                    s.active_id
                } else {
                    s.profiles[0].id.clone()
                };
                (s.profiles, active_id)
            }
            _ => {
                let default = Profile {
                    id: "default".to_string(),
                    name: "Person 1".to_string(),
                    color: DEFAULT_COLORS[0].to_string(),
                };
                (vec![default.clone()], default.id)
            }
        };

        let state = ProfilesState {
            profiles: Mutex::new(profiles),
            active_id: Mutex::new(active_id),
            file_path,
        };
        state.save();
        state
    }

    fn save(&self) {
        let stored = StoredProfiles {
            profiles: self.profiles.lock().clone(),
            active_id: self.active_id.lock().clone(),
        };
        crate::atomic_file::write_json_atomic(&self.file_path, &stored);
    }

    pub fn list(&self) -> Vec<Profile> {
        self.profiles.lock().clone()
    }

    pub fn active_id(&self) -> String {
        self.active_id.lock().clone()
    }

    pub fn create(&self, name: String, color: Option<String>) -> Profile {
        let mut profiles = self.profiles.lock();
        let color = color
            .unwrap_or_else(|| DEFAULT_COLORS[profiles.len() % DEFAULT_COLORS.len()].to_string());
        let base = format!("p-{}", now_ms());
        let mut id = base.clone();
        let mut n = 1u32;
        while profiles.iter().any(|p| p.id == id) {
            id = format!("{base}-{n}");
            n += 1;
        }
        let profile = Profile { id, name, color };
        profiles.push(profile.clone());
        drop(profiles);
        self.save();
        profile
    }

    pub fn rename(&self, id: &str, name: String) {
        let mut profiles = self.profiles.lock();
        if let Some(p) = profiles.iter_mut().find(|p| p.id == id) {
            p.name = name;
        }
        drop(profiles);
        self.save();
    }

    /// Never removes the last remaining profile — there always has to be
    /// somewhere for a freshly-launched app to land. Doesn't touch the
    /// profile's on-disk data directory (history/bookmarks/cookies etc.) —
    /// leaving it recoverable rather than silently deleting a user's data on
    /// a misclick matches this app's other "clear" actions requiring an
    /// explicit, separate confirmation.
    pub fn remove(&self, id: &str) {
        let mut profiles = self.profiles.lock();
        if profiles.len() <= 1 {
            return;
        }
        if !profiles.iter().any(|p| p.id != id) {
            log::error!("every profile carries the id being removed; refusing to empty the list");
            return;
        }
        profiles.retain(|p| p.id != id);
        let fallback = profiles
            .first()
            .map(|p| p.id.clone())
            .expect("the check above guarantees a survivor");
        drop(profiles);

        let mut active = self.active_id.lock();
        if *active == id {
            *active = fallback;
        }
        drop(active);
        self.save();
    }

    pub fn set_active(&self, id: String) {
        *self.active_id.lock() = id;
        self.save();
    }
}

/// Marks a removed profile's folder for deletion.
const REMOVED_MARKER: &str = ".removed";

/// Whether `id` can only ever name one folder directly under the profiles
/// root — no separators, no `..`, nothing empty.
fn is_plain_profile_id(id: &str) -> bool {
    !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Deletes the folder of a profile that has just been removed from the list.
///
/// Removing a profile used to take it off the list and nothing more: its
/// history, bookmarks and whole WebView2 folder — cookies, signed-in
/// sessions, cache — stayed on disk under `profiles/<id>/` for good, with
/// nothing in the browser left to reach or clear them.
///
/// The active profile's folder is still open (every webview of this run
/// lives in it), so a delete that fails leaves `.removed` behind and the
/// next launch finishes it (`sweep_removed_profiles`).
pub fn discard_profile_dir(root: &Path, id: &str) {
    if !is_plain_profile_id(id) {
        return;
    }
    let dir = root.join(id);
    if !dir.is_dir() {
        return;
    }
    if let Err(e) = remove_marked_dir(&dir) {
        log::info!("profile folder {} is in use ({e}); deleting it at next launch", dir.display());
    }
}

/// `remove_dir_all` with the marker kept in place when it fails: it deletes
/// in no fixed order, so a delete stopped halfway by a locked file could
/// have taken the marker first and left the rest unclaimed for good.
fn remove_marked_dir(dir: &Path) -> std::io::Result<()> {
    let _ = std::fs::write(dir.join(REMOVED_MARKER), b"");
    std::fs::remove_dir_all(dir).inspect_err(|_| {
        if dir.is_dir() {
            let _ = std::fs::write(dir.join(REMOVED_MARKER), b"");
        }
    })
}

/// Deletes every profile folder `discard_profile_dir` could not, other than
/// the one this launch is about to use. Only folders carrying the marker: a
/// folder without one is left alone whatever it is.
pub fn sweep_removed_profiles(root: &Path, active_id: &str) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if entry.file_name() == active_id || !path.join(REMOVED_MARKER).exists() {
            continue;
        }
        match remove_marked_dir(&path) {
            Ok(()) => log::info!("deleted removed profile folder {}", path.display()),
            Err(e) => log::warn!("could not delete removed profile folder {}: {e}", path.display()),
        }
    }
}

/// The active profile's own WebView2 user-data-folder — every tab's content
/// webview (and the overlay webview) is created with this as its
/// `data_directory`, so cookies/cache/local storage are isolated per profile
/// the same way history/bookmarks/etc. are. Set once in `setup()` from
/// `ProfilesState::active_id()`; switching profiles restarts the app (see
/// `commands::profiles::switch_profile`) rather than trying to hot-swap
/// every open webview's storage.
pub struct ProfileWebviewDir(pub PathBuf);

/// `…/profiles`, the directory every profile's own folder sits in.
///
/// Needed because a profile's *picture* is the one piece of its data the
/// browser reads while another profile is active — the switcher shows every
/// profile at once. Everything else is scoped to whichever profile is
/// running, which is why this is separate from `ProfileDataDir`.
pub struct ProfilesRoot(pub PathBuf);

/// The active profile's own directory — where its settings, history and
/// (now) its New Tab wallpaper live.
pub struct ProfileDataDir(pub PathBuf);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_removed_profile_takes_its_folder_with_it() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("p-1");
        std::fs::create_dir_all(dir.join("webview2")).unwrap();
        std::fs::write(dir.join("history.json"), b"[]").unwrap();

        discard_profile_dir(root.path(), "p-1");
        assert!(!dir.exists());
    }

    #[test]
    fn an_id_that_is_not_one_folder_name_touches_nothing() {
        let root = tempfile::tempdir().unwrap();
        let inner = root.path().join("profiles");
        std::fs::create_dir_all(inner.join("keep")).unwrap();

        discard_profile_dir(&inner, "..");
        discard_profile_dir(&inner, "../profiles");
        discard_profile_dir(&inner, "");
        assert!(inner.join("keep").exists());
    }

    #[test]
    fn the_sweep_takes_only_marked_folders_and_never_the_active_one() {
        let root = tempfile::tempdir().unwrap();
        for id in ["marked", "active", "unmarked"] {
            std::fs::create_dir_all(root.path().join(id)).unwrap();
        }
        std::fs::write(root.path().join("marked").join(REMOVED_MARKER), b"").unwrap();
        std::fs::write(root.path().join("active").join(REMOVED_MARKER), b"").unwrap();

        sweep_removed_profiles(root.path(), "active");
        assert!(!root.path().join("marked").exists());
        assert!(root.path().join("active").exists());
        assert!(root.path().join("unmarked").exists());
    }
}
