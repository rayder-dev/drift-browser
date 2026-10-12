use std::path::PathBuf;

use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Webview, WebviewBuilder, WebviewUrl,
};

use crate::plugins::bridge::{PendingRequests, REPLY_TIMEOUT};
use crate::plugins::manifest::{url_matches_pattern, PluginManifest, PluginPermission};
use crate::plugins::plugin_background_label;
use crate::plugins::storage::{InstalledPlugin, PluginsState};
use crate::plugins::ui::{
    declares_command, PaletteItem, PluginUi, PluginUiState, CHROME_OWNER, TOOLBAR_COMMAND,
};
use crate::settings::storage::SettingsState;
use crate::state::browser_state::BrowserState;
use crate::state::tab_state::TabInfo;
use crate::workspaces::session::{WorkspaceGroup, WorkspaceTab};
use crate::workspaces::stashes::{Stash, StashesState};
use serde::{Deserialize, Serialize};

#[tauri::command]
pub fn list_plugins(app: AppHandle) -> Vec<InstalledPlugin> {
    app.state::<PluginsState>().list()
}

/// Reads `plugin.json` out of `source_dir`, validates it (including
/// `minBrowserVersion` against this build's own `CARGO_PKG_VERSION`), then
/// copies the plugin's files in and registers it — disabled, with no
/// granted permissions, exactly like a freshly-installed Chrome extension
/// before its permission prompt is accepted. Called from the main window
/// (Plugins manager UI's "Load unpacked" button).
#[tauri::command]
pub fn install_plugin(app: AppHandle, source_dir: String) -> Result<InstalledPlugin, String> {
    install_from_dir(&app, &PathBuf::from(source_dir))
}

/// Plugins published on the maintainer's GitHub account (see
/// `plugins::catalog`), for the "Available plugins" block of the Plugins page.
/// `async` because it makes network requests.
#[tauri::command]
pub async fn list_available_plugins(
    refresh: bool,
) -> Result<Vec<crate::plugins::catalog::AvailablePlugin>, String> {
    crate::plugins::catalog::list_available(refresh).await
}

/// Downloads `repo`'s latest release from the maintainer's account and
/// installs it exactly like "Load unpacked" would: disabled, no permissions
/// granted, the confirmation step still ahead of it.
#[tauri::command]
pub async fn install_available_plugin(
    app: AppHandle,
    repo: String,
) -> Result<InstalledPlugin, String> {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    let staging = std::env::temp_dir().join(format!("drift-plugin-{}-{nanos}", std::process::id()));
    std::fs::create_dir_all(&staging).map_err(|e| e.to_string())?;

    let result = match crate::plugins::catalog::download_latest(&repo, &staging).await {
        Ok(()) => {
            // The signature says who made these files, not when. Whoever
            // controls the account the catalogue reads can publish an old,
            // genuinely signed release with a known hole as the "latest", so a
            // catalogue install never goes back to an older version than the
            // one already here.
            match refuse_downgrade(&app, &staging) {
                Ok(()) => install_from_dir(&app, &staging),
                Err(e) => Err(e),
            }
        }
        Err(e) => Err(e),
    };
    let _ = std::fs::remove_dir_all(&staging);
    result
}

/// Refuses a downloaded release whose version is older than the installed
/// copy of the same plugin. A first install has nothing to compare with.
fn refuse_downgrade(app: &AppHandle, source_dir: &std::path::Path) -> Result<(), String> {
    let raw = std::fs::read_to_string(source_dir.join("plugin.json"))
        .map_err(|e| format!("couldn't read plugin.json: {e}"))?;
    let manifest: PluginManifest = serde_json::from_str(crate::atomic_file::strip_bom(&raw))
        .map_err(|e| format!("invalid plugin.json: {e}"))?;
    if let Some(installed) = app.state::<PluginsState>().get(&manifest.id) {
        if crate::plugins::manifest::is_older_version(&manifest.version, &installed.manifest.version) {
            return Err(format!(
                "the catalogue offers version {} but {} is already installed; an older release is not installed over a newer one",
                manifest.version, installed.manifest.version
            ));
        }
    }
    Ok(())
}

fn install_from_dir(app: &AppHandle, source_dir: &std::path::Path) -> Result<InstalledPlugin, String> {
    let manifest_path = source_dir.join("plugin.json");
    let raw = std::fs::read_to_string(&manifest_path)
        .map_err(|e| format!("couldn't read plugin.json: {e}"))?;
    if let Some(min) = crate::plugins::manifest::requires_newer_browser(&raw, env!("CARGO_PKG_VERSION")) {
        return Err(format!(
            "this extension needs Drift {min} or newer (this build is {})",
            env!("CARGO_PKG_VERSION")
        ));
    }
    let manifest: PluginManifest = serde_json::from_str(crate::atomic_file::strip_bom(&raw))
        .map_err(|e| format!("invalid plugin.json: {e}"))?;

    if !manifest.is_compatible_with(env!("CARGO_PKG_VERSION")) {
        return Err(format!(
            "plugin requires browser version >= {} (this build is {})",
            manifest.min_browser_version.clone().unwrap_or_default(),
            env!("CARGO_PKG_VERSION")
        ));
    }

    // A reinstall (an update from the catalogue, say) leaves the plugin
    // disabled, so its running background page has to go with the old files.
    close_plugin_background(app, &manifest.id);
    app.state::<PluginUiState>().forget(&manifest.id);
    let installed = app.state::<PluginsState>().install(manifest, source_dir);
    // The plugin is disabled now; its toolbar button goes with it.
    let _ = app.emit("plugin-ui-changed", ());
    installed
}

/// Enabling grants the manifest's requested permissions (the frontend must
/// only call this after showing the user a permission-confirmation step —
/// see `PluginsPage.tsx`) and spawns the plugin's hidden background
/// webview. Disabling revokes permissions and tears the webview down.
///
/// Must be `async`: a plain command runs on the main thread, and creating the
/// background webview (`add_child`) waits for the main thread, so a plain one
/// froze right here with the plugin already saved as enabled and the
/// confirmation dialog left open (see `create_tab` in `commands/tabs.rs`).
#[tauri::command]
pub async fn set_plugin_enabled(
    app: AppHandle,
    id: String,
    enabled: bool,
) -> Result<InstalledPlugin, String> {
    let plugin = app
        .state::<PluginsState>()
        .set_enabled(&id, enabled)
        .ok_or_else(|| format!("no installed plugin with id \"{id}\""))?;

    if enabled {
        if let Err(e) = spawn_plugin_background(&app, &id) {
            // Not left saved as enabled with nothing running behind it.
            app.state::<PluginsState>().set_enabled(&id, false);
            let _ = app.emit("plugin-ui-changed", ());
            return Err(e);
        }
    } else {
        close_plugin_background(&app, &id);
        app.state::<PluginUiState>().forget(&id);
    }
    let _ = app.emit("plugin-ui-changed", ());
    Ok(plugin)
}

#[tauri::command]
pub fn uninstall_plugin(app: AppHandle, id: String) {
    close_plugin_background(&app, &id);
    app.state::<PluginUiState>().forget(&id);
    app.state::<PluginsState>().uninstall(&id);
    let _ = app.emit("plugin-ui-changed", ());
}

/// Creates `plugin-bg-<id>`, a hidden zero-size webview loading
/// `plugins.html?bg=<id>` — the same "hidden native surface" shape as
/// `commands::tabs::create_overlay_webview`, just permanent (per enabled
/// plugin) rather than shown/hidden on demand. Its capability
/// (`capabilities/plugin-host.json`, matched by the `plugin-bg-*` label
/// glob) is what actually gives it access to the `plugin_*` command
/// surface — this webview is the only place a plugin's own JS ever runs
/// with any IPC access at all.
pub fn spawn_plugin_background(app: &AppHandle, plugin_id: &str) -> Result<(), String> {
    let label = plugin_background_label(plugin_id);
    if app.get_webview(&label).is_some() {
        return Ok(());
    }
    let window = app.get_window("main").ok_or("main window not found")?;
    let mut builder = WebviewBuilder::new(
        &label,
        WebviewUrl::App(PathBuf::from(format!("plugins.html?bg={plugin_id}"))),
    )
    .additional_browser_args(crate::state::browser_state::session_browser_args());
    // The profile's folder, like every tab: one set of engine processes.
    if let Some(dir) = app.try_state::<crate::profiles::storage::ProfileWebviewDir>() {
        builder = builder.data_directory(dir.0.clone());
    }

    let plugins_state = app.state::<PluginsState>();
    if let Some(plugin) = plugins_state.get(plugin_id) {
        if let Some(bg) = &plugin.manifest.background {
            let script_path = plugins_state.resolve_plugin_file(plugin_id, &bg.script);
            if let Ok(source) = script_path
                .ok_or(())
                .and_then(|p| std::fs::read_to_string(p).map_err(|_| ()))
            {
                let wrapped = crate::plugins::background_bridge::background_script_wrapper(
                    plugin_id, &source,
                );
                builder = builder.initialization_script(wrapped);
            }
        }
    }

    let webview = window
        .add_child(
            builder,
            LogicalPosition::new(0.0, 0.0),
            LogicalSize::new(1.0, 1.0),
        )
        .map_err(|e| e.to_string())?;
    let _ = webview.hide();
    // Below the page's own policy: no request leaves for the network, so a
    // plugin cannot carry what it reads out in an image address.
    let _ = webview.with_webview(crate::plugins::network_lock::install);
    Ok(())
}

fn close_plugin_background(app: &AppHandle, plugin_id: &str) {
    if let Some(webview) = app.get_webview(&plugin_background_label(plugin_id)) {
        let _ = webview.close();
    }
}

fn plugin_id_from_label(label: &str) -> Result<String, String> {
    label
        .strip_prefix("plugin-bg-")
        .map(|s| s.to_string())
        .ok_or_else(|| "not called from a plugin background webview".to_string())
}

fn plugin_id_from_background_label(webview: &Webview) -> Result<String, String> {
    plugin_id_from_label(webview.label())
}

/// The shared "permission not granted" refusal. A plugin that is disabled
/// holds nothing, so it is refused the same way.
fn check_permission(
    state: &PluginsState,
    plugin_id: &str,
    permission: PluginPermission,
) -> Result<(), String> {
    if state.has_permission(plugin_id, permission) {
        Ok(())
    } else {
        Err(format!("permission not granted: {}", permission.as_str()))
    }
}

/// The calling plugin's id, taken from the webview label, once it has been
/// granted `permission`.
pub(super) fn authorize(
    app: &AppHandle,
    webview: &Webview,
    permission: PluginPermission,
) -> Result<String, String> {
    let plugin_id = plugin_id_from_background_label(webview)?;
    check_permission(&app.state::<PluginsState>(), &plugin_id, permission)?;
    Ok(plugin_id)
}

/// `tabs` permission: the full tab list (id/url/title/incognito), same
/// shape as the chrome UI itself sees via `BrowserState`. Only callable
/// from a plugin's own background webview (`plugin-host` capability) and
/// only once that plugin has actually been granted `tabs`.
#[tauri::command]
pub fn plugin_get_tabs(app: AppHandle, webview: Webview) -> Result<Vec<TabInfo>, String> {
    let plugin_id = plugin_id_from_background_label(&webview)?;
    if !app
        .state::<PluginsState>()
        .has_permission(&plugin_id, PluginPermission::Tabs)
    {
        return Err("permission not granted: tabs".to_string());
    }
    Ok(app.state::<BrowserState>().tabs.lock().clone())
}

#[tauri::command]
pub fn plugin_storage_get(
    app: AppHandle,
    webview: Webview,
    key: String,
) -> Result<Option<serde_json::Value>, String> {
    let plugin_id = plugin_id_from_background_label(&webview)?;
    if !app
        .state::<PluginsState>()
        .has_permission(&plugin_id, PluginPermission::Storage)
    {
        return Err("permission not granted: storage".to_string());
    }
    Ok(app.state::<PluginsState>().storage_get(&plugin_id, &key))
}

#[tauri::command]
pub fn plugin_storage_set(
    app: AppHandle,
    webview: Webview,
    key: String,
    value: serde_json::Value,
) -> Result<(), String> {
    let plugin_id = plugin_id_from_background_label(&webview)?;
    if !app
        .state::<PluginsState>()
        .has_permission(&plugin_id, PluginPermission::Storage)
    {
        return Err("permission not granted: storage".to_string());
    }
    app.state::<PluginsState>()
        .storage_set(&plugin_id, &key, value)?;
    // The plugin's own page, if one is open, re-reads what it shows.
    let _ = app.emit(
        "plugin-storage-changed",
        serde_json::json!({ "pluginId": plugin_id, "key": key }),
    );
    Ok(())
}

/// The one command a tab's content script is allowed to call at all (see
/// `capabilities/plugin-tab.json`). Validates that `plugin_id` is
/// installed+enabled *and* that its manifest actually declares a content
/// script matching this tab's current URL — a compromised page can't spoof
/// messages on behalf of a plugin it was never given to — then relays the
/// message to that plugin's background webview and awaits the matching
/// `plugin_bridge_reply`, mirroring `chrome.runtime.sendMessage`.
#[tauri::command]
pub async fn plugin_bridge_send(
    app: AppHandle,
    webview: Webview,
    plugin_id: String,
    message: serde_json::Value,
    nonce: Option<String>,
) -> Result<serde_json::Value, String> {
    let tab_id = webview
        .label()
        .strip_prefix("tab-")
        .map(|s| s.to_string())
        .ok_or_else(|| "not called from a tab webview".to_string())?;

    let nonce = nonce.unwrap_or_default();
    if !app
        .state::<crate::plugins::bridge::ContentScriptNonces>()
        .verify(&tab_id, &nonce)
    {
        return Err("plugin messaging is only available to a content script".to_string());
    }

    let plugin = app
        .state::<PluginsState>()
        .get(&plugin_id)
        .filter(|p| p.enabled)
        .ok_or_else(|| "plugin not installed or not enabled".to_string())?;

    let tab_url = app
        .state::<BrowserState>()
        .tabs
        .lock()
        .iter()
        .find(|t| t.id == tab_id)
        .map(|t| t.url.clone())
        .ok_or_else(|| "tab not found".to_string())?;

    if !crate::url_policy::is_web_content(&tab_url) {
        return Err("plugin messaging is only available to web content".to_string());
    }

    let matches = plugin.manifest.content_scripts.iter().any(|cs| {
        cs.matches
            .iter()
            .any(|pattern| url_matches_pattern(&tab_url, pattern))
    });
    if !matches {
        return Err("plugin has no content script registered for this tab".to_string());
    }

    let pending = app.state::<PendingRequests>();
    let request_id = pending.new_request_id();
    let receiver = pending.register(request_id.clone(), plugin_id.clone());

    if let Err(e) = crate::plugins::deliver(
        &app,
        &plugin_id,
        "plugin-message",
        &serde_json::json!({ "requestId": request_id, "tabId": tab_id, "message": message }),
    ) {
        app.state::<PendingRequests>().cancel(&request_id);
        return Err(e);
    }

    match tokio::time::timeout(REPLY_TIMEOUT, receiver).await {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(_)) => {
            app.state::<PendingRequests>().cancel(&request_id);
            Err("plugin background closed before replying".to_string())
        }
        Err(_) => {
            app.state::<PendingRequests>().cancel(&request_id);
            Err("plugin background did not reply in time".to_string())
        }
    }
}

/// Called by a plugin's background webview to answer a pending
/// `plugin_bridge_send` — see `PendingRequests`.
///
/// Being *a* plugin background webview is not enough to answer *any*
/// request. The label only says which plugin is calling; the reply is
/// accepted only if that is the plugin the request was actually routed to.
/// Without that comparison this command was a cross-plugin hole: request ids
/// were sequential, no permission is required to call this, and so any
/// enabled plugin — including one the user granted nothing to — could answer
/// another plugin's messages and have its own data delivered to a content
/// script running in a page it was never given access to.
#[tauri::command]
pub fn plugin_bridge_reply(
    app: AppHandle,
    webview: Webview,
    request_id: String,
    response: serde_json::Value,
) -> Result<(), String> {
    let caller = plugin_id_from_background_label(&webview)?;
    if !app
        .state::<PendingRequests>()
        .resolve(&caller, &request_id, response)
    {
        log::debug!("plugin {caller} replied to an unknown or unowned request");
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Tabs and interface. Same shape as `plugin_get_tabs`: the caller's webview
// label names the plugin, `check_permission` refuses without the grant.
// ---------------------------------------------------------------------------

const MAX_OPEN_TABS: usize = 200;
const MAX_SNAPSHOT_TABS: usize = 500;
const MAX_PAGE_MESSAGE_BYTES: usize = 1024 * 1024;
const MAX_COMMAND_TEXT: usize = 200;
const MAX_TAB_TITLE: usize = 300;

/// One tab as the window's chrome describes it: the id is what
/// `plugin_tabs_close` takes back.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotTab {
    pub id: String,
    pub url: String,
    pub title: String,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub group_id: Option<String>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct TabSnapshot {
    #[serde(default)]
    pub tabs: Vec<SnapshotTab>,
    #[serde(default)]
    pub groups: Vec<WorkspaceGroup>,
}

/// What the window's chrome answers is checked again here rather than
/// trusted: only tabs that exist, with a URL a tab may open, and only the
/// groups they point at.
fn sanitize_snapshot(snapshot: TabSnapshot, is_known: impl Fn(&str) -> bool) -> TabSnapshot {
    let tabs: Vec<SnapshotTab> = snapshot
        .tabs
        .into_iter()
        .filter(|t| is_known(&t.id) && crate::url_policy::is_navigable(&t.url))
        .take(MAX_SNAPSHOT_TABS)
        .collect();
    let groups = {
        let referenced: std::collections::HashSet<&str> =
            tabs.iter().filter_map(|t| t.group_id.as_deref()).collect();
        snapshot
            .groups
            .into_iter()
            .filter(|g| referenced.contains(g.id.as_str()))
            .collect()
    };
    TabSnapshot { tabs, groups }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenTab {
    pub url: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub group_id: Option<String>,
}

/// The tabs a plugin may open: a URL `url_policy` lets a tab navigate to
/// (never `javascript:`, `file:` or the like), at most `MAX_OPEN_TABS`, and
/// only the groups those tabs point at.
fn sanitize_open(
    tabs: Vec<OpenTab>,
    groups: Vec<WorkspaceGroup>,
) -> (Vec<WorkspaceTab>, Vec<WorkspaceGroup>) {
    let tabs: Vec<WorkspaceTab> = tabs
        .into_iter()
        .filter(|t| crate::url_policy::is_navigable(&t.url))
        .take(MAX_OPEN_TABS)
        .map(|t| WorkspaceTab {
            title: if t.title.trim().is_empty() {
                t.url.clone()
            } else {
                t.title.chars().take(MAX_TAB_TITLE).collect()
            },
            url: t.url,
            pinned: t.pinned,
            group_id: t.group_id,
        })
        .collect();
    let groups = {
        let referenced: std::collections::HashSet<&str> =
            tabs.iter().filter_map(|t| t.group_id.as_deref()).collect();
        groups
            .into_iter()
            .filter(|g| referenced.contains(g.id.as_str()))
            .collect()
    };
    (tabs, groups)
}

/// A window an ordinary tab can be read from, opened in or closed in. Private
/// windows are left out: what a plugin is given, it may write to disk.
fn require_ordinary_window(app: &AppHandle, label: &str) -> Result<(), String> {
    if !crate::browser_window::is_browser_window(label) || app.get_window(label).is_none() {
        return Err(format!("no browser window {label}"));
    }
    if crate::browser_window::is_incognito_window(label) {
        return Err("not available in a private window".to_string());
    }
    Ok(())
}

/// Asks the chrome of `window` something only it knows (pinned tabs, groups)
/// and waits for `plugin_frontend_reply`. Owned by `CHROME_OWNER`, which no
/// plugin id can equal, so a plugin cannot answer for the window.
async fn ask_chrome(
    app: &AppHandle,
    window: &str,
    event: &str,
    mut payload: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let pending = app.state::<PendingRequests>();
    let request_id = pending.new_request_id();
    let receiver = pending.register(request_id.clone(), CHROME_OWNER.to_string());
    payload["requestId"] = serde_json::Value::String(request_id.clone());
    app.emit_to(window, event, payload)
        .map_err(|e| e.to_string())?;
    match tokio::time::timeout(REPLY_TIMEOUT, receiver).await {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(_)) => {
            app.state::<PendingRequests>().cancel(&request_id);
            Err("the window closed before answering".to_string())
        }
        Err(_) => {
            app.state::<PendingRequests>().cancel(&request_id);
            Err("the window did not answer in time".to_string())
        }
    }
}

/// `tabs_snapshot` permission: the ordinary tabs of one window (no private,
/// pinned or browser-internal tabs) with their groups. `scope` is `"all"` or
/// `"active"`. The ids are remembered so that `plugin_tabs_close` can be held
/// to them.
#[tauri::command]
pub async fn plugin_tabs_snapshot(
    app: AppHandle,
    webview: Webview,
    window_label: String,
    scope: String,
) -> Result<TabSnapshot, String> {
    let plugin_id = authorize(&app, &webview, PluginPermission::TabsSnapshot)?;
    require_ordinary_window(&app, &window_label)?;
    if scope != "all" && scope != "active" {
        return Err("scope must be \"all\" or \"active\"".to_string());
    }

    let reply = ask_chrome(
        &app,
        &window_label,
        "plugin-tabs-snapshot",
        serde_json::json!({ "scope": scope }),
    )
    .await?;
    let snapshot: TabSnapshot =
        serde_json::from_value(reply).map_err(|e| format!("unexpected snapshot: {e}"))?;

    let state = app.state::<BrowserState>();
    let live: std::collections::HashSet<String> = state
        .tabs
        .lock()
        .iter()
        .filter(|t| !t.incognito)
        .map(|t| t.id.clone())
        .collect();
    let snapshot = sanitize_snapshot(snapshot, |id| {
        live.contains(id) && state.window_of(id) == window_label
    });

    app.state::<PluginUiState>()
        .remember_snapshot(&plugin_id, snapshot.tabs.iter().map(|t| t.id.clone()));
    Ok(snapshot)
}

/// `tabs_close` permission: closes tabs that `plugin_tabs_snapshot` returned
/// to this plugin, once. The window opens a blank tab first when this would
/// empty it. Resolves to how many tabs were accepted.
#[tauri::command]
pub fn plugin_tabs_close(
    app: AppHandle,
    webview: Webview,
    window_label: String,
    ids: Vec<String>,
) -> Result<usize, String> {
    let plugin_id = authorize(&app, &webview, PluginPermission::TabsClose)?;
    require_ordinary_window(&app, &window_label)?;

    let state = app.state::<BrowserState>();
    // Ids from another window are not spent: they stay licensed.
    let in_window: Vec<String> = ids
        .into_iter()
        .filter(|id| state.window_of(id) == window_label)
        .collect();
    let ids = app
        .state::<PluginUiState>()
        .take_snapshot_ids(&plugin_id, &in_window);
    if ids.is_empty() {
        return Ok(0);
    }
    let count = ids.len();
    app.emit_to(
        window_label.as_str(),
        "plugin-close-tabs",
        serde_json::json!({ "ids": ids }),
    )
    .map_err(|e| e.to_string())?;
    Ok(count)
}

/// `tabs_open` permission: opens tabs in a window, rebuilding the groups they
/// were in. Goes through the window's own restore path (`restore-stash` in
/// `App.tsx`), the one a session restore uses.
#[tauri::command]
pub fn plugin_tabs_open(
    app: AppHandle,
    webview: Webview,
    window_label: String,
    tabs: Vec<OpenTab>,
    groups: Option<Vec<WorkspaceGroup>>,
) -> Result<usize, String> {
    authorize(&app, &webview, PluginPermission::TabsOpen)?;
    require_ordinary_window(&app, &window_label)?;

    let (tabs, groups) = sanitize_open(tabs, groups.unwrap_or_default());
    if tabs.is_empty() {
        return Err("no tab with an address that can be opened".to_string());
    }
    let count = tabs.len();
    app.emit_to(
        window_label.as_str(),
        "restore-stash",
        serde_json::json!({ "tabs": tabs, "groups": groups }),
    )
    .map_err(|e| e.to_string())?;
    Ok(count)
}

/// `ui` permission: shows the plugin's own page (`ui.page`) in a tab.
#[tauri::command]
pub fn plugin_open_page(
    app: AppHandle,
    webview: Webview,
    window_label: String,
) -> Result<(), String> {
    let plugin_id = authorize(&app, &webview, PluginPermission::Ui)?;
    require_ordinary_window(&app, &window_label)?;
    let has_page = app
        .state::<PluginsState>()
        .get(&plugin_id)
        .and_then(|p| p.manifest.ui)
        .is_some_and(|ui| ui.page.is_some());
    if !has_page {
        return Err("this plugin declares no ui.page".to_string());
    }
    app.emit_to(
        window_label.as_str(),
        "open-new-tab",
        serde_json::json!({ "url": format!("browser://plugin/{plugin_id}") }),
    )
    .map_err(|e| e.to_string())
}

/// `ui` permission: retitles, greys out or hides the plugin's own toolbar
/// button (declared by `ui.toolbarButton`).
#[tauri::command]
pub fn plugin_set_button(
    app: AppHandle,
    webview: Webview,
    title: Option<String>,
    disabled: Option<bool>,
    visible: Option<bool>,
) -> Result<(), String> {
    let plugin_id = authorize(&app, &webview, PluginPermission::Ui)?;
    let has_button = app
        .state::<PluginsState>()
        .get(&plugin_id)
        .and_then(|p| p.manifest.ui)
        .is_some_and(|ui| ui.toolbar_button.is_some());
    if !has_button {
        return Err("this plugin declares no ui.toolbarButton".to_string());
    }
    app.state::<PluginUiState>()
        .set_button(&plugin_id, title, disabled, visible);
    let _ = app.emit("plugin-ui-changed", ());
    Ok(())
}

/// `ui` permission: the rows this plugin offers in the command palette.
#[tauri::command]
pub fn plugin_set_palette_items(
    app: AppHandle,
    webview: Webview,
    items: Vec<PaletteItem>,
) -> Result<(), String> {
    let plugin_id = authorize(&app, &webview, PluginPermission::Ui)?;
    app.state::<PluginUiState>().set_palette(&plugin_id, items);
    let _ = app.emit("plugin-ui-changed", ());
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyStashes {
    pub stashes: Vec<Stash>,
    /// The old "show the stash buttons" setting, so that someone who had
    /// switched the buttons off does not get them back.
    pub show_buttons: bool,
}

/// `legacy_stashes` permission: the tab stashes the browser itself kept
/// before they became a plugin. Read only; the file is left as it is.
#[tauri::command]
pub fn plugin_legacy_stashes(app: AppHandle, webview: Webview) -> Result<LegacyStashes, String> {
    authorize(&app, &webview, PluginPermission::LegacyStashes)?;
    let show_buttons = app
        .state::<SettingsState>()
        .settings
        .lock()
        .show_stash_buttons;
    Ok(LegacyStashes {
        stashes: app.state::<StashesState>().list(),
        show_buttons,
    })
}

// --- Called by a browser window's own chrome ---------------------------------

/// What enabled plugins add to the interface, for the toolbar and the
/// command palette.
#[tauri::command]
pub fn list_plugin_ui(app: AppHandle) -> Vec<PluginUi> {
    let plugins = app.state::<PluginsState>().list();
    app.state::<PluginUiState>().contributions(&plugins)
}

/// A click on a plugin's toolbar button, or a pick from the palette. Only a
/// command the plugin declared (or a palette row it pushed) is delivered, and
/// only to that plugin's own background page.
#[tauri::command]
pub fn run_plugin_command(
    app: AppHandle,
    webview: Webview,
    plugin_id: String,
    command_id: String,
    text: Option<String>,
) -> Result<(), String> {
    let window = webview.label().to_string();
    if !crate::browser_window::is_browser_window(&window) {
        return Err("not called from a browser window".to_string());
    }
    let plugin = app
        .state::<PluginsState>()
        .get(&plugin_id)
        .filter(|p| p.enabled && p.granted_permissions.contains(&PluginPermission::Ui))
        .ok_or_else(|| "plugin not installed or not enabled".to_string())?;
    let known = declares_command(&plugin, &command_id)
        || (command_id != TOOLBAR_COMMAND
            && app
                .state::<PluginUiState>()
                .has_palette_item(&plugin_id, &command_id));
    if !known {
        return Err(format!("plugin has no command \"{command_id}\""));
    }
    let text: String = text.unwrap_or_default().chars().take(MAX_COMMAND_TEXT).collect();
    crate::plugins::deliver(
        &app,
        &plugin_id,
        "plugin-command",
        &serde_json::json!({ "id": command_id, "windowLabel": window, "text": text }),
    )
}

/// A window's chrome answering `ask_chrome`.
#[tauri::command]
pub fn plugin_frontend_reply(
    app: AppHandle,
    webview: Webview,
    request_id: String,
    response: serde_json::Value,
) -> Result<(), String> {
    if !crate::browser_window::is_browser_window(webview.label()) {
        return Err("not called from a browser window".to_string());
    }
    if !app
        .state::<PendingRequests>()
        .resolve(CHROME_OWNER, &request_id, response)
    {
        log::debug!("window answered an unknown request");
    }
    Ok(())
}

// --- Called by `plugin-page.html`, the shell around a plugin's page ----------

/// The plugin a `plugin-page.html?id=<id>` tab belongs to, read from the tab's
/// committed address. This is the only place the shell's identity comes from:
/// nothing the framed page sends can change it.
fn plugin_id_from_page_url(url: &tauri::Url) -> Result<String, String> {
    if !url.host_str().is_some_and(crate::url_policy::is_app_host) || url.path() != "/plugin-page.html"
    {
        return Err("not called from a plugin page".to_string());
    }
    let id = url
        .query_pairs()
        .find(|(key, _)| key == "id")
        .map(|(_, value)| value.into_owned())
        .ok_or_else(|| "plugin page has no id".to_string())?;
    if crate::plugins::manifest::is_valid_id(&id) {
        Ok(id)
    } else {
        Err("plugin page has an invalid id".to_string())
    }
}

/// The plugin behind the caller, once it is enabled and holds `ui`: a
/// plugin-page tab, or a browser window that has that plugin's page open in a
/// panel (see `plugin_open_popup`).
fn page_plugin(app: &AppHandle, webview: &Webview) -> Result<InstalledPlugin, String> {
    let plugin_id = if crate::browser_window::is_browser_window(webview.label()) {
        // The chrome has no page address to read; the panel it opened says
        // which plugin it is, and only the window itself can open one.
        app.state::<PluginUiState>()
            .popup_plugin(webview.label())
            .ok_or_else(|| "no extension panel is open in this window".to_string())?
    } else if webview.label().starts_with("tab-") {
        let url = webview.url().map_err(|e| e.to_string())?;
        plugin_id_from_page_url(&url)?
    } else {
        return Err("not called from a plugin page".to_string());
    };
    check_permission(&app.state::<PluginsState>(), &plugin_id, PluginPermission::Ui)?;
    app.state::<PluginsState>()
        .get(&plugin_id)
        .ok_or_else(|| "plugin not installed".to_string())
}

/// Browser window only: shows `plugin_id`'s page in a panel in this window, so
/// its page commands are answered for this window until the panel is closed.
/// The plugin must be enabled, hold `ui` and declare a page.
#[tauri::command]
pub fn plugin_open_popup(app: AppHandle, webview: Webview, plugin_id: String) -> Result<(), String> {
    if !crate::browser_window::is_browser_window(webview.label()) {
        return Err("not called from a browser window".to_string());
    }
    if !crate::plugins::manifest::is_valid_id(&plugin_id) {
        return Err("invalid plugin id".to_string());
    }
    check_permission(&app.state::<PluginsState>(), &plugin_id, PluginPermission::Ui)?;
    let has_page = app
        .state::<PluginsState>()
        .get(&plugin_id)
        .and_then(|p| p.manifest.ui)
        .is_some_and(|ui| ui.page.is_some());
    if !has_page {
        return Err("this plugin declares no ui.page".to_string());
    }
    app.state::<PluginUiState>()
        .open_popup(webview.label(), &plugin_id);
    Ok(())
}

/// Browser window only: the panel is closed.
#[tauri::command]
pub fn plugin_close_popup(app: AppHandle, webview: Webview) -> Result<(), String> {
    if !crate::browser_window::is_browser_window(webview.label()) {
        return Err("not called from a browser window".to_string());
    }
    app.state::<PluginUiState>().close_popup(webview.label());
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginPageInfo {
    pub id: String,
    pub name: String,
    pub page: String,
}

#[tauri::command]
pub fn plugin_page_info(app: AppHandle, webview: Webview) -> Result<PluginPageInfo, String> {
    let plugin = page_plugin(&app, &webview)?;
    let page = plugin
        .manifest
        .ui
        .and_then(|ui| ui.page)
        .ok_or_else(|| "this plugin declares no ui.page".to_string())?;
    Ok(PluginPageInfo {
        id: plugin.manifest.id,
        name: plugin.manifest.name,
        page,
    })
}

/// Reads one of the plugin's own storage keys for its page (`storage`
/// permission as well). Reading only: writes go through the background page,
/// the one writer.
#[tauri::command]
pub fn plugin_page_storage_get(
    app: AppHandle,
    webview: Webview,
    key: String,
) -> Result<Option<serde_json::Value>, String> {
    let plugin = page_plugin(&app, &webview)?;
    let id = plugin.manifest.id;
    check_permission(&app.state::<PluginsState>(), &id, PluginPermission::Storage)?;
    Ok(app.state::<PluginsState>().storage_get(&id, &key))
}

/// A message from the plugin's page to its background page
/// (`runtime.onPageMessage`); resolves to the handler's answer.
#[tauri::command]
pub async fn plugin_page_send(
    app: AppHandle,
    webview: Webview,
    message: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let plugin = page_plugin(&app, &webview)?;
    let plugin_id = plugin.manifest.id;
    if message.to_string().len() > MAX_PAGE_MESSAGE_BYTES {
        return Err("message is too large".to_string());
    }

    let pending = app.state::<PendingRequests>();
    let request_id = pending.new_request_id();
    let receiver = pending.register(request_id.clone(), plugin_id.clone());

    if let Err(e) = crate::plugins::deliver(
        &app,
        &plugin_id,
        "plugin-page-message",
        &serde_json::json!({ "requestId": request_id, "message": message }),
    ) {
        app.state::<PendingRequests>().cancel(&request_id);
        return Err(e);
    }

    match tokio::time::timeout(REPLY_TIMEOUT, receiver).await {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(_)) => {
            app.state::<PendingRequests>().cancel(&request_id);
            Err("plugin background closed before replying".to_string())
        }
        Err(_) => {
            app.state::<PendingRequests>().cancel(&request_id);
            Err("plugin background did not reply in time".to_string())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugins::manifest::{BackgroundEntry, PluginManifest, UiEntry};

    /// Every new command name a plugin background may call, with the
    /// permission it needs. The commands themselves need an `AppHandle`, so
    /// what is exercised here is the check each one starts with.
    const GATED: &[PluginPermission] = &[
        PluginPermission::TabsSnapshot,
        PluginPermission::TabsOpen,
        PluginPermission::TabsClose,
        PluginPermission::Ui,
        PluginPermission::LegacyStashes,
    ];

    fn state_with(
        dir: &tempfile::TempDir,
        permissions: Vec<PluginPermission>,
        enable: bool,
    ) -> PluginsState {
        let state = PluginsState::load(dir.path().to_path_buf());
        let source = dir.path().join("source");
        std::fs::create_dir_all(&source).unwrap();
        let manifest = PluginManifest {
            id: "stashes".into(),
            name: "Stashes".into(),
            version: "1.0.0".into(),
            description: String::new(),
            names: Default::default(),
            descriptions: Default::default(),
            author: String::new(),
            min_browser_version: None,
            permissions,
            background: Some(BackgroundEntry {
                script: "background.js".into(),
            }),
            content_scripts: vec![],
            icon: None,
            ui: Some(UiEntry::default()),
        };
        state.install(manifest, &source).unwrap();
        if enable {
            state.set_enabled("stashes", true).unwrap();
        }
        state
    }

    #[test]
    fn a_plugin_is_refused_what_it_was_not_granted() {
        let dir = tempfile::tempdir().unwrap();
        // Installed but never enabled: nothing is granted yet.
        let state = state_with(&dir, GATED.to_vec(), false);
        for permission in GATED {
            let error = check_permission(&state, "stashes", *permission).unwrap_err();
            assert_eq!(error, format!("permission not granted: {}", permission.as_str()));
        }
    }

    #[test]
    fn enabling_grants_only_what_the_manifest_asked_for() {
        let dir = tempfile::tempdir().unwrap();
        let state = state_with(&dir, vec![PluginPermission::Ui], true);
        assert!(check_permission(&state, "stashes", PluginPermission::Ui).is_ok());
        for permission in [
            PluginPermission::TabsSnapshot,
            PluginPermission::TabsOpen,
            PluginPermission::TabsClose,
            PluginPermission::LegacyStashes,
        ] {
            assert!(check_permission(&state, "stashes", permission).is_err());
        }
    }

    #[test]
    fn a_disabled_plugin_holds_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let state = state_with(&dir, GATED.to_vec(), true);
        state.set_enabled("stashes", false).unwrap();
        for permission in GATED {
            assert!(check_permission(&state, "stashes", *permission).is_err());
        }
        assert!(check_permission(&state, "unknown", PluginPermission::Ui).is_err());
    }

    /// The plugin is named by the webview label, so only a plugin background
    /// can be one: a page or the chrome calling these gets nothing.
    #[test]
    fn only_a_plugin_background_label_names_a_plugin() {
        assert_eq!(plugin_id_from_label("plugin-bg-stashes").unwrap(), "stashes");
        for label in ["main", "overlay", "tab-3", "win-2", "plugin-tab-3", ""] {
            assert!(plugin_id_from_label(label).is_err(), "{label:?} named a plugin");
        }
    }

    fn url(raw: &str) -> tauri::Url {
        tauri::Url::parse(raw).unwrap()
    }

    #[test]
    fn a_plugin_page_is_named_by_its_own_address_only() {
        assert_eq!(
            plugin_id_from_page_url(&url("http://tauri.localhost/plugin-page.html?id=stashes"))
                .unwrap(),
            "stashes"
        );
        for bad in [
            "http://tauri.localhost/plugin-page.html",
            "http://tauri.localhost/plugin-page.html?id=",
            "http://tauri.localhost/plugin-page.html?id=../x",
            "http://tauri.localhost/plugins.html?id=stashes",
            "http://tauri.localhost/history.html?id=stashes",
            "https://evil.test/plugin-page.html?id=stashes",
            "http://drift-plugin.localhost/plugin-page.html?id=stashes",
        ] {
            assert!(plugin_id_from_page_url(&url(bad)).is_err(), "{bad} named a plugin");
        }
    }

    fn tab(id: &str, url: &str, group: Option<&str>) -> SnapshotTab {
        SnapshotTab {
            id: id.into(),
            url: url.into(),
            title: url.into(),
            pinned: false,
            group_id: group.map(str::to_string),
        }
    }

    fn group(id: &str) -> WorkspaceGroup {
        WorkspaceGroup {
            id: id.into(),
            name: id.into(),
            color: "blue".into(),
            collapsed: false,
        }
    }

    #[test]
    fn a_snapshot_keeps_only_real_tabs_with_real_addresses_and_their_groups() {
        let snapshot = TabSnapshot {
            tabs: vec![
                tab("1", "https://a.test/", Some("g1")),
                tab("2", "javascript:alert(1)", Some("g2")),
                tab("3", "https://c.test/", None),
                tab("9", "https://ghost.test/", None),
            ],
            groups: vec![group("g1"), group("g2"), group("g3")],
        };
        let live = ["1", "2", "3"];
        let clean = sanitize_snapshot(snapshot, |id| live.contains(&id));
        let ids: Vec<&str> = clean.tabs.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ids, ["1", "3"]);
        let groups: Vec<&str> = clean.groups.iter().map(|g| g.id.as_str()).collect();
        assert_eq!(groups, ["g1"]);
    }

    #[test]
    fn a_plugin_cannot_open_an_address_a_tab_may_not_navigate_to() {
        let tabs = vec![
            OpenTab {
                url: "https://ok.test/".into(),
                title: String::new(),
                pinned: false,
                group_id: Some("g".into()),
            },
            OpenTab {
                url: "javascript:alert(1)".into(),
                title: "x".into(),
                pinned: false,
                group_id: None,
            },
            OpenTab {
                url: "file:///C:/secret.txt".into(),
                title: "x".into(),
                pinned: false,
                group_id: None,
            },
        ];
        let (tabs, groups) = sanitize_open(tabs, vec![group("g"), group("unused")]);
        assert_eq!(tabs.len(), 1);
        assert_eq!(tabs[0].url, "https://ok.test/");
        assert_eq!(tabs[0].title, "https://ok.test/");
        assert_eq!(groups.len(), 1);
    }

    #[test]
    fn opening_is_bounded() {
        let tabs: Vec<OpenTab> = (0..MAX_OPEN_TABS + 50)
            .map(|i| OpenTab {
                url: format!("https://a.test/{i}"),
                title: String::new(),
                pinned: false,
                group_id: None,
            })
            .collect();
        assert_eq!(sanitize_open(tabs, vec![]).0.len(), MAX_OPEN_TABS);
    }
}
