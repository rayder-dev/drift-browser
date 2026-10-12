//! Automatic deletion of old history (`Settings::history_retention_days`).
//!
//! Run once at launch and every few hours after, and straight away when the
//! setting changes. 0 days means "keep it": nothing is ever deleted by this.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Emitter, Manager};

use super::storage::HistoryState;
use crate::settings::storage::SettingsState;

const DAY_MS: i64 = 24 * 60 * 60 * 1000;
const EVERY: Duration = Duration::from_secs(6 * 60 * 60);

/// Deletes the history older than the configured number of days, along with
/// the page text kept for searching it: the text of a page nobody can find in
/// the history any more must not outlive its row.
pub fn prune_now(app: &AppHandle) {
    let days = app.state::<SettingsState>().settings.lock().history_retention_days;
    if days == 0 {
        return;
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let cutoff = now - i64::from(days) * DAY_MS;
    let history = app.state::<HistoryState>();
    let removed = history.remove_older_than(cutoff);
    if removed == 0 {
        return;
    }
    let remaining: std::collections::HashSet<String> =
        history.recent(None, usize::MAX).into_iter().map(|e| e.url).collect();
    app.state::<crate::page_index::storage::PageIndexState>()
        .retain_urls(&remaining);
    log::info!("deleted {removed} history entries older than {days} days");
    let _ = app.emit("history-changed", ());
}

/// The background half: prune shortly after launch, then every `EVERY`. The
/// first wait is for the rest of start-up to finish registering its state.
pub async fn run(app: AppHandle) {
    tokio::time::sleep(Duration::from_secs(20)).await;
    loop {
        prune_now(&app);
        tokio::time::sleep(EVERY).await;
    }
}
