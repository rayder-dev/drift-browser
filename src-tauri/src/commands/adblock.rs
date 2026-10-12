use std::sync::Arc;

use tauri::{AppHandle, Manager};

use crate::adblock::engine::{AdblockEngine, SiteBlockedStats, TrackerCount};

#[tauri::command]
pub fn get_blocked_count(app: AppHandle) -> u64 {
    app.state::<Arc<AdblockEngine>>().blocked_count()
}

/// Requests blocked on the page the given tab is currently showing.
///
/// Backs the toolbar badge. Separate from `get_blocked_count`, which is the
/// session-wide total the tracker dashboard reports — a badge sitting next to
/// one page's address bar showing a process-wide running total was answering
/// a question nobody asked.
#[tauri::command]
pub fn get_tab_blocked_count(app: AppHandle, id: String) -> u64 {
    app.state::<Arc<AdblockEngine>>().tab_blocked_count(&id)
}

/// The hosts blocked on the page a tab is showing, most blocked first. Backs
/// the shield's tooltip: the count says how many, this says which.
#[tauri::command]
pub fn get_tab_blocked_hosts(app: AppHandle, id: String) -> Vec<TrackerCount> {
    app.state::<Arc<AdblockEngine>>().tab_blocked_hosts(&id, 12)
}

/// Per-site tracker breakdown for the tracker dashboard (browser://adblock-stats).
#[tauri::command]
pub fn get_adblock_site_stats(app: AppHandle) -> Vec<SiteBlockedStats> {
    app.state::<Arc<AdblockEngine>>().site_stats(50)
}

#[tauri::command]
pub fn clear_adblock_stats(app: AppHandle) {
    app.state::<Arc<AdblockEngine>>().clear_stats();
}
