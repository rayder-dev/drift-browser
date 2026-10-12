use parking_lot::Mutex;
use std::collections::HashMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash, Debug)]
#[serde(rename_all = "snake_case")]
pub enum PermissionKind {
    Camera,
    Microphone,
    Geolocation,
    Notifications,
    /// Not a real WebView2 `PermissionRequested` kind (cookies aren't part
    /// of that API) — enforced separately by clearing cookies for the
    /// origin on every page load while set to `Deny` (see
    /// `permissions::native::apply_cookie_policy`), not by intercepting a
    /// permission prompt.
    Cookies,
    /// Not a real WebView2 permission kind either, for the same reason
    /// `Cookies` is not — there is no `PermissionRequested` for playback.
    /// Enforced in the page by `crate::autoplay`'s script, which is told the
    /// decision for this origin on every page load.
    Autoplay,
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum PermissionValue {
    Allow,
    Deny,
    Ask,
}

pub struct PermissionsState {
    entries: Mutex<HashMap<String, HashMap<PermissionKind, PermissionValue>>>,
    file_path: PathBuf,
}

impl PermissionsState {
    pub fn load(data_dir: PathBuf) -> Self {
        let file_path = data_dir.join("permissions.json");
        let entries = crate::atomic_file::read_json_or_default(&file_path);
        PermissionsState {
            entries: Mutex::new(entries),
            file_path,
        }
    }

    fn save(&self, entries: &HashMap<String, HashMap<PermissionKind, PermissionValue>>) {
        crate::atomic_file::write_json_atomic(&self.file_path, entries);
    }

    /// `Ask` (the safe default) when nothing's been stored for this
    /// origin/kind yet.
    pub fn get(&self, origin: &str, kind: PermissionKind) -> PermissionValue {
        self.entries
            .lock()
            .get(origin)
            .and_then(|m| m.get(&kind))
            .copied()
            .unwrap_or(PermissionValue::Ask)
    }

    pub fn set(&self, origin: String, kind: PermissionKind, value: PermissionValue) {
        let mut entries = self.entries.lock();
        entries.entry(origin).or_default().insert(kind, value);
        self.save(&entries);
    }

    pub fn list_for_origin(&self, origin: &str) -> HashMap<PermissionKind, PermissionValue> {
        self.entries.lock().get(origin).cloned().unwrap_or_default()
    }

    /// Every origin with at least one saved decision, sorted by origin —
    /// for the Site Permissions overview page (`list_for_origin` only
    /// covers one origin at a time, which is all the per-site popup ever
    /// needed before now).
    pub fn list_all(&self) -> Vec<(String, HashMap<PermissionKind, PermissionValue>)> {
        let mut all: Vec<(String, HashMap<PermissionKind, PermissionValue>)> = self
            .entries
            .lock()
            .iter()
            .map(|(origin, kinds)| (origin.clone(), kinds.clone()))
            .collect();
        all.sort_by(|a, b| a.0.cmp(&b.0));
        all
    }

    /// Deletes one kind's saved decision for an origin — distinct from
    /// `set(origin, kind, Ask)`, which would still leave a (now-default)
    /// entry behind; this actually drops the row, including the origin's
    /// own map entry once it has no kinds left in it.
    pub fn remove(&self, origin: &str, kind: PermissionKind) {
        let mut entries = self.entries.lock();
        if let Some(kinds) = entries.get_mut(origin) {
            kinds.remove(&kind);
            if kinds.is_empty() {
                entries.remove(origin);
            }
        }
        self.save(&entries);
    }

    /// Deletes every saved decision for an origin in one call — the Site
    /// Permissions page's per-row "Reset" action.
    pub fn remove_origin(&self, origin: &str) {
        let mut entries = self.entries.lock();
        entries.remove(origin);
        self.save(&entries);
    }
}
