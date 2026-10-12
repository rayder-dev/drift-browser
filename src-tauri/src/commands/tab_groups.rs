use tauri::{AppHandle, Manager};

use crate::tab_groups::storage::{TabGroup, TabGroupsState};

/// Far more than a tab bar could plausibly hold. `save_tab_groups` writes its
/// whole argument straight to disk on every call with no other size check —
/// this is what stops that from being a disk-fill DoS via one oversized IPC
/// call, the same unbounded-store shape already fixed elsewhere (history
/// titles, in-page find matches).
const MAX_GROUPS: usize = 500;

/// Per-group cap on the same reasoning — a window cannot actually have more
/// open tabs than this without the rest of the UI having fallen over first.
const MAX_TAB_IDS_PER_GROUP: usize = 2000;

#[tauri::command]
pub fn list_tab_groups(app: AppHandle) -> Vec<TabGroup> {
    app.state::<TabGroupsState>().list()
}

/// Each browser window's latest groups. The file holds all of them: a window
/// saving its own list used to replace the whole file, wiping the groups of
/// every other window until they happened to save again.
static WINDOW_GROUPS: std::sync::LazyLock<
    parking_lot::Mutex<std::collections::BTreeMap<String, Vec<TabGroup>>>,
> = std::sync::LazyLock::new(Default::default);

fn merged(windows: &std::collections::BTreeMap<String, Vec<TabGroup>>) -> Vec<TabGroup> {
    let mut all: Vec<TabGroup> = windows.values().flatten().cloned().collect();
    all.truncate(MAX_GROUPS);
    all
}

#[tauri::command]
pub fn save_tab_groups(app: AppHandle, webview: tauri::Webview, mut groups: Vec<TabGroup>) {
    groups.truncate(MAX_GROUPS);
    for group in &mut groups {
        group.tab_ids.truncate(MAX_TAB_IDS_PER_GROUP);
    }
    let window = crate::browser_window::of_webview(&webview);
    let all = {
        let mut windows = WINDOW_GROUPS.lock();
        windows.insert(window, groups);
        merged(&windows)
    };
    app.state::<TabGroupsState>().replace(all);
}

/// Drops a closed window's groups from the saved file.
pub fn forget_window(app: &AppHandle, window: &str) {
    let all = {
        let mut windows = WINDOW_GROUPS.lock();
        if windows.remove(window).is_none() {
            return;
        }
        merged(&windows)
    };
    app.state::<TabGroupsState>().replace(all);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn group(id: &str) -> TabGroup {
        TabGroup {
            id: id.into(),
            name: id.into(),
            color: "blue".into(),
            collapsed: false,
            tab_ids: vec!["1".into()],
        }
    }

    #[test]
    fn one_windows_groups_do_not_replace_anothers() {
        let mut windows = std::collections::BTreeMap::new();
        windows.insert("main".to_string(), vec![group("a")]);
        windows.insert("win-2".to_string(), vec![group("b"), group("c")]);
        let ids: Vec<String> = merged(&windows).into_iter().map(|g| g.id).collect();
        assert_eq!(ids, ["a", "b", "c"]);
        windows.insert("main".to_string(), vec![]);
        assert_eq!(merged(&windows).len(), 2);
    }
}
