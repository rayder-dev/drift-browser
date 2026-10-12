//! The sweep that puts `crate::throttle`'s budgets into effect, plus the
//! two commands the UI needs to show what it did.

use std::collections::HashMap;

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};

use crate::settings::storage::SettingsState;
use crate::state::browser_state::BrowserState;
use crate::throttle::policy::{next_level, Budget, TabSample};

/// How often background tabs are measured and their levels revisited.
///
/// Its own timer rather than a rider on the 30-second suspension sweep in
/// `lib.rs`: that interval is chosen for a decision measured in minutes,
/// and half a minute of a background tab pinning a core before anything
/// happens is long enough for the user to hear the fan and go looking. Ten
/// seconds is also the shortest this usefully goes — CPU here is a rate
/// between two samples, so the interval *is* the averaging window, and a
/// much shorter one starts reporting the noise of individual frames.
pub const BUDGET_SWEEP_INTERVAL: std::time::Duration = std::time::Duration::from_secs(10);

/// A tab's current throttle level, for the tab preview card.
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TabThrottle {
    pub id: String,
    pub level: u8,
}

/// Every tab currently held below full speed. Tabs at level 0 are omitted
/// rather than listed as zero — the frontend renders nothing for them, and
/// the common case is that this is empty.
#[tauri::command]
pub fn get_throttled_tabs(app: AppHandle) -> Vec<TabThrottle> {
    app.state::<BrowserState>()
        .throttle_levels
        .lock()
        .iter()
        .filter(|(_, level)| **level > 0)
        .map(|(id, level)| TabThrottle {
            id: id.clone(),
            level: *level,
        })
        .collect()
}

/// Lifts the throttle off one tab by hand — the "let this one run" escape
/// hatch on the preview card, for when the rules got a tab wrong and the
/// user wants it back now rather than after writing a rule.
///
/// Deliberately not sticky: the next sweep may throttle it again if it is
/// still over budget. Making it permanent is what a `never` rule is for,
/// and quietly turning a click into a permanent exemption would leave the
/// user with a rule they never wrote and cannot find.
#[tauri::command]
pub fn release_tab_throttle(app: AppHandle, id: String) -> Result<(), String> {
    crate::throttle::release(&app, &id);
    Ok(())
}

/// Tells the chrome a tab's level changed, so the preview card can show it.
pub fn emit_level(app: &AppHandle, id: &str, level: u8) {
    let _ = app.emit("tab-throttle-changed", json!({ "id": id, "level": level }));
}

/// Background sweep, run every `BUDGET_SWEEP_INTERVAL` from its own task in
/// `lib.rs`'s `setup()`.
///
/// Measures every live tab, asks `policy::next_level` what each background
/// one should be at, and pushes any change into the page. Tabs that are on
/// screen (see `visible` below) and suspended tabs are walked back to full
/// speed rather than merely skipped: a tab that was throttled and has since
/// become one of those must not stay throttled because nothing looked at it
/// again.
pub async fn run_budget_sweep(app: &AppHandle) {
    let (enabled, global, rules) = {
        let settings_state = app.state::<SettingsState>();
        let settings = settings_state.settings.lock();
        (
            settings.tab_budget_enabled,
            Budget {
                cpu_percent: settings.tab_cpu_budget_percent,
                memory_mb: settings.tab_memory_budget_mb,
            },
            settings.tab_budget_rules.clone(),
        )
    };

    if !enabled {
        release_everything(app);
        return;
    }

    let state = app.state::<BrowserState>();
    let tabs = state.tabs.lock().clone();
    let suspended = state.suspended.lock().clone();
    let visible = state.on_screen_tab_ids();

    let background_exists = tabs
        .iter()
        .any(|tab| !visible.contains(&tab.id) && !suspended.contains(&tab.id));
    let anything_throttled = !state.throttle_levels.lock().is_empty();
    if !background_exists && !anything_throttled {
        return;
    }

    let samples = match sample_tabs(app).await {
        Some(samples) => samples,
        None => return,
    };

    let mut changes: Vec<(String, u8)> = Vec::new();
    {
        let activity = state.activity.lock();
        let mut levels = state.throttle_levels.lock();

        levels.retain(|id, _| tabs.iter().any(|tab| &tab.id == id));

        for tab in &tabs {
            let current = levels.get(&tab.id).copied().unwrap_or(0);
            let wanted = if visible.contains(&tab.id) || suspended.contains(&tab.id) {
                0
            } else {
                let a = activity.get(&tab.id);
                let measured = samples.get(&tab.id);
                next_level(
                    current,
                    &TabSample {
                        host: host_of(&tab.url),
                        cpu_percent: measured.and_then(|m| m.cpu_percent),
                        memory_bytes: measured.map(|m| m.bytes),
                        audible: a.is_some_and(|a| a.playing_audio),
                        protected: a.is_some_and(|a| a.pinned || a.suspension_disabled),
                        shared_process: measured.is_some_and(|m| m.shared),
                    },
                    global,
                    &rules,
                )
            };
            if wanted == current {
                continue;
            }
            if wanted == 0 {
                levels.remove(&tab.id);
            } else {
                levels.insert(tab.id.clone(), wanted);
            }
            changes.push((tab.id.clone(), wanted));
        }
    }

    for (id, level) in changes {
        crate::throttle::apply_level(app, &id, level);
        emit_level(app, &id, level);
    }
}

/// Hands every throttled tab back its timers and forgets it.
fn release_everything(app: &AppHandle) {
    let throttled: Vec<String> = app
        .state::<BrowserState>()
        .throttle_levels
        .lock()
        .drain()
        .map(|(id, _)| id)
        .collect();
    for id in throttled {
        crate::throttle::apply_level(app, &id, 0);
        emit_level(app, &id, 0);
    }
}

/// One round of per-tab CPU/RAM measurement, keyed by tab id.
///
/// `None` when the sample could not be taken at all (no main thread to hop
/// to), which is a reason to do nothing this round rather than to treat
/// every tab as having no measurements — the latter would walk every
/// throttled tab back down a level on a machine where sampling never works.
async fn sample_tabs(app: &AppHandle) -> Option<HashMap<String, crate::memory::TabMemory>> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let app_for_sample = app.clone();
    app.run_on_main_thread(move || {
        let mut tx = Some(tx);
        crate::memory::sample(app_for_sample, move |result| {
            if let Some(tx) = tx.take() {
                let _ = tx.send(result);
            }
        });
    })
    .ok()?;
    let samples = rx.await.ok()?;
    Some(samples.into_iter().map(|m| (m.id.clone(), m)).collect())
}

/// Host of a tab's current address, or an empty string when it has none a
/// rule could sensibly be written for.
///
/// Web schemes only: `browser://newtab` parses perfectly well and would
/// hand back a "host" of `newtab`, which is not a site and must not be
/// matchable by a rule someone wrote for one. Such a tab still gets the
/// global budget — it just cannot be named.
fn host_of(url: &str) -> String {
    let Ok(parsed) = tauri::Url::parse(url) else {
        return String::new();
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return String::new();
    }
    parsed.host_str().unwrap_or_default().to_string()
}

#[cfg(test)]
mod tests {
    use super::host_of;

    #[test]
    fn a_host_is_taken_from_the_address_and_missing_ones_are_empty() {
        assert_eq!(
            host_of("https://www.youtube.com/watch?v=1"),
            "www.youtube.com"
        );
        assert_eq!(host_of("browser://newtab"), "");
        assert_eq!(host_of("not a url"), "");
    }
}
