//! What enabled plugins add to the browser's own interface: a toolbar button,
//! command palette entries and a page of their own.
//!
//! The manifest declares what exists (`ui` in `plugin.json`); this holds what
//! a running plugin changes about it afterwards -- the button's title, whether
//! it is greyed out or hidden, the palette rows it pushed. All of it is
//! memory only: a plugin starts again from its manifest.

use std::collections::{HashMap, HashSet};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};

use super::manifest::{ButtonAction, ButtonPlacement, PluginPermission, UiCommand};
use super::storage::InstalledPlugin;

const MAX_TEXT: usize = 80;
const MAX_PALETTE_ITEMS: usize = 20;
/// The id the toolbar button reports in `runtime.onCommand`, alongside the
/// ids of declared commands. Not a valid command id, so no command can take it.
pub const TOOLBAR_COMMAND: &str = "@toolbar";
/// Owner of a request answered by a browser window's own chrome rather than
/// by a plugin. `@` is not a legal plugin id character, so no plugin can
/// answer in its place -- see `PendingRequests::resolve`.
pub const CHROME_OWNER: &str = "@chrome";

#[derive(Clone, Default)]
struct ButtonState {
    title: Option<String>,
    disabled: bool,
    hidden: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteItem {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub sublabel: String,
}

#[derive(Default)]
pub struct PluginUiState {
    buttons: Mutex<HashMap<String, ButtonState>>,
    palette: Mutex<HashMap<String, Vec<PaletteItem>>>,
    /// Tab ids each plugin was handed by `plugin_tabs_snapshot`. A plugin may
    /// close only tabs it has been shown, never a guessed id.
    snapshot_ids: Mutex<HashMap<String, HashSet<String>>>,
    /// Browser window label -> the plugin whose page is open in a panel there.
    /// Set only by the window itself (`plugin_open_popup`); it is what lets the
    /// window's chrome, which has no page address of its own, ask for that one
    /// plugin's page commands.
    popups: Mutex<HashMap<String, String>>,
    /// When each plugin last showed a notification, for the rate limit.
    notices: Mutex<HashMap<String, Vec<std::time::Instant>>>,
}

/// A plugin may show this many notifications in `NOTICE_WINDOW`.
const MAX_NOTICES: usize = 3;
const NOTICE_WINDOW: std::time::Duration = std::time::Duration::from_secs(60);

fn clip(text: &str) -> String {
    text.trim().chars().take(MAX_TEXT).collect()
}

impl PluginUiState {
    pub fn set_button(
        &self,
        plugin_id: &str,
        title: Option<String>,
        disabled: Option<bool>,
        visible: Option<bool>,
    ) {
        let mut buttons = self.buttons.lock();
        let state = buttons.entry(plugin_id.to_string()).or_default();
        if let Some(title) = title {
            let title = clip(&title);
            state.title = (!title.is_empty()).then_some(title);
        }
        if let Some(disabled) = disabled {
            state.disabled = disabled;
        }
        if let Some(visible) = visible {
            state.hidden = !visible;
        }
    }

    pub fn set_palette(&self, plugin_id: &str, items: Vec<PaletteItem>) {
        let items: Vec<PaletteItem> = items
            .into_iter()
            .filter(|item| {
                !item.id.is_empty() && item.id.len() <= 64 && !item.label.trim().is_empty()
            })
            .take(MAX_PALETTE_ITEMS)
            .map(|item| PaletteItem {
                id: item.id,
                label: clip(&item.label),
                sublabel: clip(&item.sublabel),
            })
            .collect();
        self.palette.lock().insert(plugin_id.to_string(), items);
    }

    pub fn remember_snapshot(&self, plugin_id: &str, ids: impl IntoIterator<Item = String>) {
        self.snapshot_ids
            .lock()
            .entry(plugin_id.to_string())
            .or_default()
            .extend(ids);
    }

    /// The part of `ids` this plugin was shown, forgetting them as they are
    /// taken: one snapshot licenses one close.
    pub fn take_snapshot_ids(&self, plugin_id: &str, ids: &[String]) -> Vec<String> {
        let mut held = self.snapshot_ids.lock();
        let Some(known) = held.get_mut(plugin_id) else {
            return Vec::new();
        };
        ids.iter()
            .filter(|id| known.remove(id.as_str()))
            .cloned()
            .collect()
    }

    /// Whether `plugin_id` currently offers a palette row with this id.
    pub fn has_palette_item(&self, plugin_id: &str, item_id: &str) -> bool {
        self.palette
            .lock()
            .get(plugin_id)
            .is_some_and(|items| items.iter().any(|item| item.id == item_id))
    }

    /// Whether `plugin_id` may show a notification at `now`; counts it if so.
    /// A notification takes over the screen for a moment, so a plugin gets a
    /// few a minute and no more.
    pub fn allow_notice(&self, plugin_id: &str, now: std::time::Instant) -> bool {
        let mut notices = self.notices.lock();
        let recent = notices.entry(plugin_id.to_string()).or_default();
        recent.retain(|shown| now.saturating_duration_since(*shown) < NOTICE_WINDOW);
        if recent.len() >= MAX_NOTICES {
            return false;
        }
        recent.push(now);
        true
    }

    pub fn open_popup(&self, window: &str, plugin_id: &str) {
        self.popups.lock().insert(window.to_string(), plugin_id.to_string());
    }

    pub fn close_popup(&self, window: &str) {
        self.popups.lock().remove(window);
    }

    /// The plugin whose panel is open in `window`, if any.
    pub fn popup_plugin(&self, window: &str) -> Option<String> {
        self.popups.lock().get(window).cloned()
    }

    /// A plugin that is disabled or removed keeps nothing.
    pub fn forget(&self, plugin_id: &str) {
        self.popups.lock().retain(|_, open| open != plugin_id);
        self.buttons.lock().remove(plugin_id);
        self.palette.lock().remove(plugin_id);
        self.snapshot_ids.lock().remove(plugin_id);
    }

    /// Every enabled plugin that holds the `ui` permission, with what it
    /// currently shows.
    pub fn contributions(&self, plugins: &[InstalledPlugin]) -> Vec<PluginUi> {
        let buttons = self.buttons.lock();
        let palette = self.palette.lock();
        plugins
            .iter()
            .filter(|p| p.enabled && p.granted_permissions.contains(&PluginPermission::Ui))
            .filter_map(|p| {
                let ui = p.manifest.ui.as_ref()?;
                let state = buttons.get(&p.manifest.id).cloned().unwrap_or_default();
                Some(PluginUi {
                    plugin_id: p.manifest.id.clone(),
                    plugin_name: p.manifest.name.clone(),
                    has_page: ui.page.is_some(),
                    button: ui.toolbar_button.as_ref().map(|b| ButtonView {
                        command: TOOLBAR_COMMAND.to_string(),
                        placement: ButtonPlacement::Toolbar,
                        action: ButtonAction::Command,
                        title: state.title.clone().unwrap_or_else(|| b.title.clone()),
                        titles: if state.title.is_some() {
                            Default::default()
                        } else {
                            b.titles.clone()
                        },
                        icon: b.icon.clone(),
                        disabled: state.disabled,
                        hidden: state.hidden,
                    }),
                    extra_buttons: ui
                        .extra_buttons
                        .iter()
                        .map(|b| ButtonView {
                            command: b.command.clone(),
                            placement: b.placement,
                            action: b.action,
                            title: b.title.clone(),
                            titles: b.titles.clone(),
                            icon: b.icon.clone(),
                            disabled: state.disabled,
                            hidden: state.hidden,
                        })
                        .collect(),
                    commands: ui.commands.clone(),
                    palette_items: palette.get(&p.manifest.id).cloned().unwrap_or_default(),
                })
            })
            .collect()
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ButtonView {
    /// What a click runs: `@toolbar` for the main button, a declared command
    /// id for an extra one.
    pub command: String,
    pub placement: ButtonPlacement,
    pub action: ButtonAction,
    pub title: String,
    /// The manifest's titles for other languages. Ignored once the plugin has
    /// set a title of its own.
    pub titles: std::collections::BTreeMap<String, String>,
    pub icon: Option<String>,
    pub disabled: bool,
    pub hidden: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginUi {
    pub plugin_id: String,
    pub plugin_name: String,
    pub has_page: bool,
    pub button: Option<ButtonView>,
    pub extra_buttons: Vec<ButtonView>,
    pub commands: Vec<UiCommand>,
    pub palette_items: Vec<PaletteItem>,
}

/// Whether `command_id` is something `plugin` declared: one of its commands,
/// or the toolbar button when it has one.
pub fn declares_command(plugin: &InstalledPlugin, command_id: &str) -> bool {
    let Some(ui) = &plugin.manifest.ui else {
        return false;
    };
    if command_id == TOOLBAR_COMMAND {
        return ui.toolbar_button.is_some();
    }
    ui.commands.iter().any(|c| c.id == command_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugins::manifest::{BackgroundEntry, PluginManifest, ToolbarButton, UiEntry};

    fn plugin(id: &str, enabled: bool, permissions: Vec<PluginPermission>) -> InstalledPlugin {
        InstalledPlugin {
            manifest: PluginManifest {
                id: id.into(),
                name: id.into(),
                version: "1.0.0".into(),
                description: String::new(),
                names: Default::default(),
                descriptions: Default::default(),
                author: String::new(),
                min_browser_version: None,
                permissions: permissions.clone(),
                background: Some(BackgroundEntry {
                    script: "background.js".into(),
                }),
                content_scripts: vec![],
                icon: None,
                ui: Some(UiEntry {
                    page: Some("page.html".into()),
                    toolbar_button: Some(ToolbarButton {
                        icon: None,
                        title: "Stash".into(),
                        titles: Default::default(),
                    }),
                    extra_buttons: vec![],
                    context_menu: vec![],
                    commands: vec![UiCommand {
                        id: "stash-all".into(),
                        title: "Stash all tabs".into(),
                        takes_text: true,
                        titles: Default::default(),
                    }],
                }),
            },
            enabled,
            granted_permissions: if enabled { permissions } else { vec![] },
        }
    }

    #[test]
    fn a_plugin_gets_a_few_notifications_a_minute() {
        let state = PluginUiState::default();
        let start = std::time::Instant::now();
        for _ in 0..MAX_NOTICES {
            assert!(state.allow_notice("notes", start));
        }
        assert!(!state.allow_notice("notes", start));
        // Another plugin has its own allowance.
        assert!(state.allow_notice("other", start));
        // And the allowance comes back once the minute is over.
        assert!(state.allow_notice("notes", start + NOTICE_WINDOW));
    }

    #[test]
    fn a_popup_belongs_to_one_window_and_goes_with_its_plugin() {
        let state = PluginUiState::default();
        state.open_popup("main", "notes");
        assert_eq!(state.popup_plugin("main").as_deref(), Some("notes"));
        assert_eq!(state.popup_plugin("win-2"), None);
        state.close_popup("main");
        assert_eq!(state.popup_plugin("main"), None);
        state.open_popup("main", "notes");
        state.forget("notes");
        assert_eq!(state.popup_plugin("main"), None);
    }

    #[test]
    fn only_enabled_plugins_with_the_ui_permission_contribute() {
        let state = PluginUiState::default();
        let plugins = vec![
            plugin("on", true, vec![PluginPermission::Ui]),
            plugin("off", false, vec![PluginPermission::Ui]),
            plugin("no-ui", true, vec![PluginPermission::Storage]),
        ];
        let shown = state.contributions(&plugins);
        assert_eq!(shown.len(), 1);
        assert_eq!(shown[0].plugin_id, "on");
    }

    #[test]
    fn a_plugin_can_retitle_hide_and_disable_its_own_button() {
        let state = PluginUiState::default();
        let plugins = vec![plugin("a", true, vec![PluginPermission::Ui])];

        state.set_button("a", Some("Stash 3 tabs".into()), Some(true), Some(false));
        let button = state.contributions(&plugins).remove(0).button.unwrap();
        assert_eq!(button.title, "Stash 3 tabs");
        assert!(button.disabled);
        assert!(button.hidden);

        state.forget("a");
        let button = state.contributions(&plugins).remove(0).button.unwrap();
        assert_eq!(button.title, "Stash");
        assert!(!button.hidden);
    }

    #[test]
    fn palette_rows_are_bounded_and_clipped() {
        let state = PluginUiState::default();
        let items: Vec<PaletteItem> = (0..50)
            .map(|i| PaletteItem {
                id: format!("i{i}"),
                label: "x".repeat(500),
                sublabel: String::new(),
            })
            .collect();
        state.set_palette("a", items);
        let plugins = vec![plugin("a", true, vec![PluginPermission::Ui])];
        let rows = state.contributions(&plugins).remove(0).palette_items;
        assert_eq!(rows.len(), MAX_PALETTE_ITEMS);
        assert!(rows.iter().all(|r| r.label.chars().count() == MAX_TEXT));
    }

    #[test]
    fn a_plugin_closes_only_tabs_it_was_shown_and_only_once() {
        let state = PluginUiState::default();
        state.remember_snapshot("a", ["1".to_string(), "2".to_string()]);

        let taken = state.take_snapshot_ids("a", &["2".into(), "9".into()]);
        assert_eq!(taken, vec!["2".to_string()]);
        assert!(state.take_snapshot_ids("a", &["2".into()]).is_empty());
        assert!(state.take_snapshot_ids("b", &["1".into()]).is_empty());
        assert_eq!(
            state.take_snapshot_ids("a", &["1".into()]),
            vec!["1".to_string()]
        );
    }

    #[test]
    fn only_declared_commands_can_be_run() {
        let p = plugin("a", true, vec![PluginPermission::Ui]);
        assert!(declares_command(&p, "stash-all"));
        assert!(declares_command(&p, TOOLBAR_COMMAND));
        assert!(!declares_command(&p, "delete-everything"));
    }
}
