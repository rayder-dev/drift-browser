use parking_lot::Mutex;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

pub(crate) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// A saved tab group's identity/appearance — mirrors the frontend's
/// `TabGroup` (`state/TabSystemContext.tsx`) minus `tabIds`; membership is
/// instead reconstructed from each `WorkspaceTab.group_id` pointing back at
/// a group's `id` here. That `id` is only meaningful within one `Session` —
/// restoring mints fresh client-side group ids and uses this one purely to
/// look up which restored tabs belong together.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceGroup {
    pub id: String,
    pub name: String,
    pub color: String,
    pub collapsed: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceTab {
    pub url: String,
    pub title: String,
    pub pinned: bool,
    /// References a `WorkspaceGroup.id` in the same `Session`, or `None` if
    /// this tab wasn't in a group.
    #[serde(default)]
    pub group_id: Option<String>,
}

/// The single auto-saved "last session" snapshot, overwritten every time
/// it's saved.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub saved_at: i64,
    pub tabs: Vec<WorkspaceTab>,
    #[serde(default)]
    pub groups: Vec<WorkspaceGroup>,
}

/// Written from the frontend right before the window actually closes (see
/// `TabSystemContext.tsx`'s `onCloseRequested` handler — Rust has no
/// visibility into pinned/group state on its own) and read back on the next
/// launch if `settings.restore_last_session_on_launch` is on.
pub struct SessionState {
    session: Mutex<Option<Session>>,
    file_path: PathBuf,
}

impl SessionState {
    pub fn load(profile_dir: PathBuf) -> Self {
        let file_path = profile_dir.join("session.json");
        let session: Option<Session> = crate::atomic_file::read_json_or_default(&file_path);
        SessionState {
            session: Mutex::new(session),
            file_path,
        }
    }

    pub fn save(&self, tabs: Vec<WorkspaceTab>, groups: Vec<WorkspaceGroup>) {
        let session = Session {
            saved_at: now_ms(),
            tabs,
            groups,
        };
        crate::atomic_file::write_json_atomic(&self.file_path, &session);
        *self.session.lock() = Some(session);
    }

    pub fn get(&self) -> Option<Session> {
        self.session.lock().clone()
    }

    pub fn clear(&self) {
        *self.session.lock() = None;
        let _ = std::fs::remove_file(&self.file_path);
    }
}
