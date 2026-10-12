use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager};

use crate::security::ThreatList;
use crate::settings::storage::{Settings, SettingsPatch, SettingsState};

#[tauri::command]
pub fn get_settings(app: AppHandle) -> Settings {
    app.state::<SettingsState>().settings.lock().clone()
}

/// Just the interface language setting (`"auto"`, `"en"` or `"ru"`), for
/// the browser's own pages to pick their strings at startup — they need
/// nothing else from the settings, so they are not given all of them.
#[tauri::command]
pub fn get_ui_language(app: AppHandle) -> String {
    app.state::<SettingsState>().settings.lock().ui_language.clone()
}

#[tauri::command]
pub fn update_settings(app: AppHandle, patch: SettingsPatch) -> Result<Settings, String> {
    let affects_layout = crate::state::browser_state::patch_affects_layout(&patch);
    let dark_mode_changed = patch.force_dark_web_content;
    let webrtc_protection_changed = patch.webrtc_ip_protection;
    let cookie_banners_changed = patch.block_cookie_banners.is_some();
    let fingerprint_protection_changed = patch.fingerprint_protection;
    let tracking_prevention_changed = patch.tracking_prevention.clone();
    let history_retention_changed = patch.history_retention_days.is_some();
    let shortcuts_changed = patch.custom_shortcuts.is_some();
    let phishing_just_enabled = patch.phishing_protection_enabled == Some(true);

    let updated = {
        let settings_state = app.state::<SettingsState>();
        let mut settings = settings_state.settings.lock();
        settings.apply_patch(patch);
        settings_state.save(&settings);
        settings.clone()
    };

    if affects_layout {
        super::tabs::reposition_all_tabs(&app)?;
    }
    if let Some(enabled) = dark_mode_changed {
        super::tabs::apply_force_dark_to_all_tabs(&app, enabled);
    }
    if let Some(enabled) = webrtc_protection_changed {
        super::tabs::apply_webrtc_protection_to_all_tabs(&app, enabled);
    }
    if let Some(enabled) = fingerprint_protection_changed {
        super::tabs::apply_fingerprint_protection_to_all_tabs(&app, enabled);
    }
    if tracking_prevention_changed.is_some() {
        #[cfg(windows)]
        crate::privacy::apply_tracking_prevention_to_all_tabs(&app, &updated.tracking_prevention);
    }
    if history_retention_changed {
        crate::history::retention::prune_now(&app);
    }
    if cookie_banners_changed {
        crate::adblock::rebuild_engine(&app);
    }
    if shortcuts_changed {
        *app.state::<crate::shortcuts::ShortcutMap>().0.write() =
            crate::shortcuts::build(&updated.custom_shortcuts);
    }
    if phishing_just_enabled {
        let threat_list = app.state::<Arc<ThreatList>>().inner().clone();
        if threat_list.len() == 0 {
            if let Ok(cache_dir) = app.path().app_cache_dir() {
                tauri::async_runtime::spawn(async move {
                    let text = crate::security::load_threat_list(&cache_dir).await;
                    if text.trim().is_empty() {
                        return;
                    }
                    let _ = tauri::async_runtime::spawn_blocking(move || {
                        threat_list.replace_domains(&text);
                        log::info!(
                            "phishing/malware threat list loaded: {} domains",
                            threat_list.len()
                        );
                    })
                    .await;
                });
            }
        }
    }

    let _ = app.emit("settings-changed", &updated);
    Ok(updated)
}
