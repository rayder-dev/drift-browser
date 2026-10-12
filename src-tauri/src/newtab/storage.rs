use parking_lot::Mutex;
use std::collections::HashSet;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PinnedShortcut {
    pub url: String,
    pub label: String,
}

/// Persisted overlay on top of `HistoryState::top_sites` for the New Tab
/// page's shortcut grid: `pinned` are shortcuts the user added by hand
/// (shown ahead of history-derived ones), `hidden` are URLs taken off the
/// grid — from either origin — that should stop reappearing even though
/// they're still, and remain, in real browsing history.
///
#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ShortcutsData {
    pinned: Vec<PinnedShortcut>,
    hidden: Vec<String>,
}

/// Most removed-tile URLs remembered at once. Comfortably more than the
/// grid ever shows (see `commands::newtab::get_new_tab_shortcuts`'s
/// `limit`), so the cap only ever discards entries that stopped mattering.
const MAX_HIDDEN: usize = 200;

pub struct NewTabShortcutsState {
    data: Mutex<ShortcutsData>,
    file_path: PathBuf,
}

impl NewTabShortcutsState {
    pub fn load(data_dir: PathBuf) -> Self {
        let file_path = data_dir.join("newtab_shortcuts.json");
        let data = crate::atomic_file::read_json_or_default(&file_path);
        NewTabShortcutsState {
            data: Mutex::new(data),
            file_path,
        }
    }

    fn save(&self, data: &ShortcutsData) {
        crate::atomic_file::write_json_atomic(&self.file_path, data);
    }

    /// Pins a manual shortcut — de-duped by URL (re-pinning just updates the
    /// label) and un-hidden if it was previously removed, so "add it back"
    /// after a removal behaves the way a user expects.
    pub fn pin(&self, url: String, label: String) {
        let mut data = self.data.lock();
        data.hidden.retain(|u| u != &url);
        if let Some(existing) = data.pinned.iter_mut().find(|p| p.url == url) {
            existing.label = label;
        } else {
            data.pinned.push(PinnedShortcut { url, label });
        }
        self.save(&data);
    }

    /// Removes a shortcut regardless of whether it came from a manual pin or
    /// from history — pinned entries are dropped outright, and the URL is
    /// remembered in `hidden` so a highly-visited page doesn't just
    /// reappear from `HistoryState::top_sites` on the next load.
    ///
    /// The `hidden` list is capped at `MAX_HIDDEN`, oldest first. It only
    /// ever grew before: every "remove this tile" was remembered forever,
    /// including for pages that long since fell out of history and could
    /// never have come back anyway. The oldest entries are the safest to
    /// forget — a tile that has not been visited enough to re-enter
    /// `top_sites` in all that time is not about to reappear, and if it
    /// does, hiding it again is one click.
    pub fn remove(&self, url: &str) {
        let mut data = self.data.lock();
        data.pinned.retain(|p| p.url != url);
        if !data.hidden.iter().any(|u| u == url) {
            data.hidden.push(url.to_string());
        }
        if data.hidden.len() > MAX_HIDDEN {
            let excess = data.hidden.len() - MAX_HIDDEN;
            data.hidden.drain(0..excess);
        }
        self.save(&data);
    }

    pub fn pinned(&self) -> Vec<PinnedShortcut> {
        self.data.lock().pinned.clone()
    }

    pub fn hidden(&self) -> HashSet<String> {
        self.data.lock().hidden.iter().cloned().collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state() -> (tempfile::TempDir, NewTabShortcutsState) {
        let dir = tempfile::tempdir().unwrap();
        let state = NewTabShortcutsState::load(dir.path().to_path_buf());
        (dir, state)
    }

    #[test]
    fn removing_hides_the_url_and_drops_any_pin() {
        let (_dir, state) = state();
        state.pin("https://a.test/".into(), "A".into());
        state.remove("https://a.test/");
        assert!(state.pinned().is_empty());
        assert!(state.hidden().contains("https://a.test/"));
    }

    #[test]
    fn re_pinning_un_hides_and_updates_the_label() {
        let (_dir, state) = state();
        state.pin("https://a.test/".into(), "A".into());
        state.remove("https://a.test/");
        state.pin("https://a.test/".into(), "Renamed".into());
        assert!(!state.hidden().contains("https://a.test/"));
        assert_eq!(state.pinned().len(), 1);
        assert_eq!(state.pinned()[0].label, "Renamed");
    }

    #[test]
    fn hiding_the_same_url_twice_stores_it_once() {
        let (_dir, state) = state();
        state.remove("https://a.test/");
        state.remove("https://a.test/");
        assert_eq!(state.hidden().len(), 1);
    }

    /// The list used to grow for the life of the profile.
    #[test]
    fn the_hidden_list_is_bounded_and_drops_the_oldest() {
        let (_dir, state) = state();
        for i in 0..MAX_HIDDEN + 50 {
            state.remove(&format!("https://s{i}.test/"));
        }
        let hidden = state.hidden();
        assert_eq!(hidden.len(), MAX_HIDDEN, "hidden list grew past its cap");
        assert!(
            !hidden.contains("https://s0.test/"),
            "oldest entry was kept"
        );
        assert!(hidden.contains(&format!("https://s{}.test/", MAX_HIDDEN + 49)));
    }
}
