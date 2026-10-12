use parking_lot::Mutex;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabGroup {
    pub id: String,
    pub name: String,
    pub color: String,
    pub collapsed: bool,
    pub tab_ids: Vec<String>,
}

/// Persists the tab bar's color-coded groups (`TabSystemContext.tsx`) —
/// previously 100% client-side React state, lost on every reload. Mirrors
/// `profiles::storage::ProfilesState`'s load/save pattern, but with a single
/// coarse `replace` instead of per-field CRUD: the frontend already owns
/// the authoritative in-memory group list (creation, renaming, membership,
/// collapse) and just needs somewhere to persist/restore the whole thing,
/// the same way `commands::tabs::set_split_panes` replaces its list
/// wholesale rather than exposing add/remove commands.
pub struct TabGroupsState {
    groups: Mutex<Vec<TabGroup>>,
    file_path: PathBuf,
}

impl TabGroupsState {
    pub fn load(profile_dir: PathBuf) -> Self {
        let file_path = profile_dir.join("tab_groups.json");
        let groups: Vec<TabGroup> = crate::atomic_file::read_json_or_default(&file_path);
        TabGroupsState {
            groups: Mutex::new(groups),
            file_path,
        }
    }

    pub fn list(&self) -> Vec<TabGroup> {
        self.groups.lock().clone()
    }

    pub fn replace(&self, groups: Vec<TabGroup>) {
        crate::atomic_file::write_json_atomic(&self.file_path, &groups);
        *self.groups.lock() = groups;
    }
}
