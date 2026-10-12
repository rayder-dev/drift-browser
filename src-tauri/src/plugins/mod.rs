pub mod background_bridge;
pub mod bridge;
pub mod catalog;
pub mod content_bridge;
pub mod manifest;
pub mod network_lock;
pub mod page;
pub mod signing;
pub mod storage;
pub mod ui;

/// Webview label for a plugin's hidden background context — mirrors
/// `state::tab_state::tab_webview_label`. Also doubles as the capability
/// glob target (`plugin-bg-*` in `capabilities/plugin-host.json`).
pub fn plugin_background_label(plugin_id: &str) -> String {
    format!("plugin-bg-{plugin_id}")
}

/// Hands one event to a plugin's background page.
///
/// By calling into the page (`window.__driftDeliver`, defined by
/// `background_bridge`), not by emitting a Tauri event it listens for. A page
/// that can listen can listen to *everything* the app broadcasts to every
/// webview -- the whole settings object (sync passphrase included), the
/// bookmark list, the download list -- and no plugin permission would stand in
/// its way. So the plugin's background has no event access at all
/// (`capabilities/plugin-host.json`), and what is addressed to it arrives
/// here.
pub fn deliver(
    app: &tauri::AppHandle,
    plugin_id: &str,
    event: &str,
    payload: &serde_json::Value,
) -> Result<(), String> {
    use tauri::Manager;
    let webview = app
        .get_webview(&plugin_background_label(plugin_id))
        .ok_or_else(|| "the extension's background page is not running".to_string())?;
    let event = serde_json::to_string(event).map_err(|e| e.to_string())?;
    let payload = serde_json::to_string(payload).map_err(|e| e.to_string())?;
    webview
        .eval(format!(
            "window.__driftDeliver && window.__driftDeliver({event}, {payload});"
        ))
        .map_err(|e| e.to_string())
}
