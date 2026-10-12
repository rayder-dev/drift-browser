//! The tab stashes the browser kept before they became a plugin.
//!
//! Read only. `tab_stashes.json` stays exactly as it was and nothing writes to
//! it any more: the plugin that replaced the built-in feature reads it once,
//! through `plugin_legacy_stashes`, to carry someone's saved sets over. The
//! file is also still part of a profile backup (see `backup`), so a set that
//! was never migrated is not lost with it.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use super::session::{WorkspaceGroup, WorkspaceTab};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stash {
    pub id: String,
    pub name: String,
    pub created_at: i64,
    pub tabs: Vec<WorkspaceTab>,
    #[serde(default)]
    pub groups: Vec<WorkspaceGroup>,
}

pub struct StashesState {
    stashes: Vec<Stash>,
}

impl StashesState {
    pub fn load(profile_dir: PathBuf) -> Self {
        let file_path = profile_dir.join("tab_stashes.json");
        StashesState {
            stashes: crate::atomic_file::read_json_or_default(&file_path),
        }
    }

    /// Newest first, the order the old stashes page showed them in.
    pub fn list(&self) -> Vec<Stash> {
        let mut stashes = self.stashes.clone();
        stashes.sort_by_key(|s| std::cmp::Reverse(s.created_at));
        stashes
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_saved_file_is_read_newest_first_and_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tab_stashes.json");
        let raw = r#"[
            {"id":"a","name":"old","createdAt":1,"tabs":[]},
            {"id":"b","name":"new","createdAt":2,"tabs":[]}
        ]"#;
        std::fs::write(&path, raw).unwrap();

        let state = StashesState::load(dir.path().to_path_buf());
        let ids: Vec<String> = state.list().into_iter().map(|s| s.id).collect();
        assert_eq!(ids, ["b", "a"]);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), raw);
    }

    #[test]
    fn a_missing_file_is_an_empty_list() {
        let dir = tempfile::tempdir().unwrap();
        assert!(StashesState::load(dir.path().to_path_buf()).list().is_empty());
    }
}
