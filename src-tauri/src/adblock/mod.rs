pub mod allowlist;
pub mod cname;
pub mod cookie_banners;
pub mod cosmetic;
pub mod engine;
pub mod filter_lists;
pub mod generic_hide;
pub mod procedural;
pub mod scriptlet_updates;
pub mod timing;
pub mod video_ads;
pub mod youtube_ads;

#[cfg(windows)]
pub mod webview_filter;

use std::path::Path;
use std::sync::Arc;

use tauri::{AppHandle, Manager};

/// Builds the rule text the engine should be running, given what the user
/// has switched on.
///
/// The two sets are cached and fetched independently (see
/// `filter_lists::load_annoyance_rules`), so this is only ever a
/// concatenation — which is also all the engine needs, rules being
/// line-oriented.
pub async fn combined_rules(cache_dir: &Path, include_annoyances: bool) -> filter_lists::RuleSet {
    let mut ads = filter_lists::load_filter_rules(cache_dir).await;
    if !include_annoyances {
        return ads;
    }
    let annoyances = filter_lists::load_annoyance_rules(cache_dir).await;
    ads.extend(&annoyances);
    ads
}

/// Installs uBO's scriptlets from a new release, if one is out and a check is
/// due. Cheap when nothing is due — one file read and a timestamp compare.
pub async fn refresh_scriptlets(engine: &engine::AdblockEngine, cache_dir: &Path) {
    if let Some((_tag, resources)) = scriptlet_updates::refresh_if_due(cache_dir).await {
        engine.install_extra_resources(&resources);
    }
}

/// Re-reads both rule sets and swaps them into the live engine.
///
/// Called when `block_cookie_banners` is toggled, because the cookie rules
/// are *in the engine* rather than applied per page — there is nothing a
/// running tab could consult to notice the change. Open tabs pick the new
/// rules up on their next navigation, same as any other rule refresh; the
/// alternative (reloading every tab under the user) is more disruptive than
/// the wait.
pub fn rebuild_engine(app: &AppHandle) {
    let Ok(cache_dir) = app.path().app_cache_dir() else {
        return;
    };
    let include_annoyances = app
        .state::<crate::settings::storage::SettingsState>()
        .settings
        .lock()
        .block_cookie_banners;
    let engine = app.state::<Arc<engine::AdblockEngine>>().inner().clone();

    tauri::async_runtime::spawn(async move {
        let rules = combined_rules(&cache_dir, include_annoyances).await;
        if rules.is_empty() {
            return;
        }
        let _ = tauri::async_runtime::spawn_blocking(move || {
            engine.replace_rules_cached(&rules, &cache_dir);
            log::info!(
                "adblock rules rebuilt (cookie notices {})",
                if include_annoyances { "on" } else { "off" }
            );
        })
        .await;
    });
}
