use tauri::{AppHandle, Manager};

use crate::workspaces::session::{Session, SessionState, WorkspaceGroup, WorkspaceTab};

/// Overwrites the single auto-saved "last session" snapshot — called from
/// the frontend right before the window closes (see
/// `TabSystemContext.tsx`'s `onCloseRequested` handler). Rust has no
/// visibility into pinned/group state on its own, which is why this takes
/// `tabs`/`groups` as arguments instead of reading `BrowserState`.
///
/// Every browser window saves its own tabs, and the file holds all of them:
/// the first window's, then each other window's in turn. Each window's
/// latest snapshot is kept here so that one window saving does not drop the
/// others' tabs from the file. A closed window's entry goes with it (see
/// `forget_window`), so its tabs are not brought back next time.
#[tauri::command]
pub fn save_session(
    app: AppHandle,
    webview: tauri::Webview,
    tabs: Vec<WorkspaceTab>,
    groups: Vec<WorkspaceGroup>,
) {
    let window = crate::browser_window::of_webview(&webview);
    let (tabs, groups) = {
        let mut snapshots = WINDOW_SNAPSHOTS.lock();
        snapshots.insert(window, (tabs, groups));
        merged(&snapshots)
    };
    app.state::<SessionState>().save(tabs, groups);
}

type Snapshot = (Vec<WorkspaceTab>, Vec<WorkspaceGroup>);

static WINDOW_SNAPSHOTS: std::sync::LazyLock<
    parking_lot::Mutex<std::collections::BTreeMap<String, Snapshot>>,
> = std::sync::LazyLock::new(Default::default);

/// The first window's snapshot, then the others in label order.
fn merged(snapshots: &std::collections::BTreeMap<String, Snapshot>) -> Snapshot {
    let main = snapshots.get(crate::browser_window::MAIN);
    let others = snapshots
        .iter()
        .filter(|(label, _)| label.as_str() != crate::browser_window::MAIN)
        .map(|(_, snapshot)| snapshot);
    let mut tabs = Vec::new();
    let mut groups = Vec::new();
    for (window_tabs, window_groups) in main.into_iter().chain(others) {
        tabs.extend(window_tabs.iter().cloned());
        groups.extend(window_groups.iter().cloned());
    }
    (tabs, groups)
}

/// Drops a closed window's tabs from the saved session.
pub fn forget_window(app: &AppHandle, window: &str) {
    let (tabs, groups) = {
        let mut snapshots = WINDOW_SNAPSHOTS.lock();
        if snapshots.remove(window).is_none() {
            return;
        }
        merged(&snapshots)
    };
    app.state::<SessionState>().save(tabs, groups);
}

/// Read on launch when `settings.restore_last_session_on_launch` is on —
/// see `TabSystemContext.tsx`'s startup bootstrap effect.
#[tauri::command]
pub fn get_last_session(app: AppHandle) -> Option<Session> {
    app.state::<SessionState>().get()
}

#[tauri::command]
pub fn clear_session(app: AppHandle) {
    app.state::<SessionState>().clear();
}
