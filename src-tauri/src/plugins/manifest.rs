use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash, Debug)]
#[serde(rename_all = "snake_case")]
pub enum PluginPermission {
    /// Read the tab list (id/url/title) across all tabs.
    Tabs,
    /// Act on whichever tab is active when a message is sent — no standing
    /// access to the full tab list.
    ActiveTab,
    /// Per-plugin key/value storage (`plugin_storage_get`/`plugin_storage_set`).
    Storage,
    /// Reserved for a future Rust-mediated fetch proxy — accepted in a
    /// manifest so plugins can declare intent, but no command grants
    /// anything for it yet; `PluginsState::has_permission` always denies it.
    Network,
    /// Snapshot of the ordinary tabs of one window, with their pinned and
    /// group state (`plugin_tabs_snapshot`).
    TabsSnapshot,
    /// Open tabs, restoring their groups (`plugin_tabs_open`).
    TabsOpen,
    /// Close tabs a snapshot returned (`plugin_tabs_close`).
    TabsClose,
    /// A toolbar button, command palette entries and a page of its own.
    Ui,
    /// Read the tab stashes the browser itself used to keep
    /// (`plugin_legacy_stashes`). Read only.
    LegacyStashes,
    /// Read the bookmarks and their folders. Never the hidden ones: those are
    /// kept behind their own password and a plugin is not given them even
    /// when that is open.
    BookmarksRead,
    /// Add, rename and remove bookmarks (never a hidden one).
    BookmarksWrite,
    /// Search the browsing history.
    HistoryRead,
    /// Remove pages from the browsing history. Not clear it all.
    HistoryWrite,
    /// See the downloads list (names, addresses, progress; never where on
    /// disk a file was saved).
    DownloadsRead,
    /// Pause, resume, cancel and remove downloads. Not start one.
    DownloadsControl,
    /// Show a short message to the person, inside the browser. Rate limited.
    Notifications,
    /// Add items to the right-click menu of a page (`ui.contextMenu`).
    ContextMenu,
}

impl PluginPermission {
    /// The manifest spelling, for "permission not granted: <name>".
    pub fn as_str(self) -> &'static str {
        match self {
            PluginPermission::Tabs => "tabs",
            PluginPermission::ActiveTab => "active_tab",
            PluginPermission::Storage => "storage",
            PluginPermission::Network => "network",
            PluginPermission::TabsSnapshot => "tabs_snapshot",
            PluginPermission::TabsOpen => "tabs_open",
            PluginPermission::TabsClose => "tabs_close",
            PluginPermission::Ui => "ui",
            PluginPermission::LegacyStashes => "legacy_stashes",
            PluginPermission::BookmarksRead => "bookmarks_read",
            PluginPermission::BookmarksWrite => "bookmarks_write",
            PluginPermission::HistoryRead => "history_read",
            PluginPermission::HistoryWrite => "history_write",
            PluginPermission::DownloadsRead => "downloads_read",
            PluginPermission::DownloadsControl => "downloads_control",
            PluginPermission::Notifications => "notifications",
            PluginPermission::ContextMenu => "context_menu",
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundEntry {
    pub script: String,
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum RunAt {
    DocumentStart,
    DocumentEnd,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentScriptEntry {
    pub matches: Vec<String>,
    pub js: Vec<String>,
    #[serde(default = "default_run_at")]
    pub run_at: RunAt,
}

fn default_run_at() -> RunAt {
    RunAt::DocumentEnd
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolbarButton {
    /// Icon file inside the plugin directory.
    #[serde(default)]
    pub icon: Option<String>,
    pub title: String,
    /// The title in other interface languages (`{"ru": "..."}`); `title` is
    /// used for any language not listed.
    #[serde(default)]
    pub titles: std::collections::BTreeMap<String, String>,
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ButtonPlacement {
    /// At the left end of the tab strip, ahead of the first tab.
    TabsStart,
    /// The toolbar -- and where a placement this browser does not know goes,
    /// so a newer plugin still loads here rather than not at all.
    #[default]
    #[serde(other)]
    Toolbar,
}

/// What a click on an extra button does.
#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ButtonAction {
    /// Opens the plugin's `ui.page` in a panel under the button instead of in
    /// a tab.
    Popup,
    /// The button is a tab of its own: choosing it shows the plugin's
    /// `ui.page` in the window and lights the button up as the open tab, with
    /// no tab added to the strip. Choosing it again goes back.
    View,
    /// Runs the button's `command` in the plugin's background page -- and what
    /// an action this browser does not know does, so a plugin written for a
    /// newer browser still loads here, its button doing the plain thing.
    #[default]
    #[serde(other)]
    Command,
}

/// A further toolbar button next to `ToolbarButton`. A click runs `command`,
/// one of the plugin's own `ui.commands`.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtraButton {
    pub command: String,
    /// Where the button sits; the toolbar unless said otherwise.
    #[serde(default)]
    pub placement: ButtonPlacement,
    #[serde(default)]
    pub action: ButtonAction,
    #[serde(default)]
    pub icon: Option<String>,
    pub title: String,
    /// As `ToolbarButton::titles`.
    #[serde(default)]
    pub titles: std::collections::BTreeMap<String, String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiCommand {
    pub id: String,
    pub title: String,
    /// The command palette passes what has been typed after the command's
    /// words (`runtime.onCommand`'s `text`), the way "Stash all tabs as X"
    /// takes its name.
    #[serde(default)]
    pub takes_text: bool,
    /// As `ToolbarButton::titles`.
    #[serde(default)]
    pub titles: std::collections::BTreeMap<String, String>,
}

/// Where in a page a right-click has to land for an item to be offered.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MenuContext {
    /// Anywhere on a page.
    Page,
    /// On a link.
    Link,
    /// With text selected.
    Selection,
    /// A place a newer browser offers and this one does not: never matches.
    #[serde(other)]
    Unknown,
}

/// One item the plugin adds to the right-click menu. Choosing it runs
/// `command` (one of `ui.commands`) in the plugin's background page, which is
/// handed what was clicked -- only then.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextMenuItem {
    pub command: String,
    pub title: String,
    /// As `ToolbarButton::titles`.
    #[serde(default)]
    pub titles: std::collections::BTreeMap<String, String>,
    pub contexts: Vec<MenuContext>,
}

/// What a plugin adds to the browser's own interface. Needs `Ui`.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiEntry {
    /// HTML file shown in a tab at `browser://plugin/<id>`, inside a
    /// sandboxed frame (see `plugins::page`).
    #[serde(default)]
    pub page: Option<String>,
    #[serde(default)]
    pub toolbar_button: Option<ToolbarButton>,
    /// Buttons after the main one. Hidden and greyed out together with it
    /// (`ui.setButton`).
    #[serde(default)]
    pub extra_buttons: Vec<ExtraButton>,
    #[serde(default)]
    pub commands: Vec<UiCommand>,
    /// Items for the page's right-click menu. Needs `ContextMenu` as well.
    #[serde(default)]
    pub context_menu: Vec<ContextMenuItem>,
}

const MAX_UI_COMMANDS: usize = 8;
const MAX_EXTRA_BUTTONS: usize = 3;
const MAX_CONTEXT_MENU_ITEMS: usize = 4;
const MAX_UI_TEXT: usize = 80;

const MAX_TITLE_LANGUAGES: usize = 4;

/// `{"ru": "Title"}`: a short language code and a title of the usual length.
fn check_titles(titles: &std::collections::BTreeMap<String, String>) -> Result<(), String> {
    if titles.len() > MAX_TITLE_LANGUAGES {
        return Err(format!("titles holds at most {MAX_TITLE_LANGUAGES} languages"));
    }
    for (language, title) in titles {
        let language_ok = (2..=5).contains(&language.len())
            && language.chars().all(|c| c.is_ascii_lowercase() || c == '-');
        if !language_ok {
            return Err(format!("\"{language}\" is not a language code"));
        }
        if title.trim().is_empty() || title.chars().count() > MAX_UI_TEXT {
            return Err("titles must be 1-80 characters".to_string());
        }
    }
    Ok(())
}

const MAX_DESCRIPTION: usize = 300;

/// `{"ru": "A sentence or two"}`: a short language code and a text of the usual length.
fn check_descriptions(texts: &std::collections::BTreeMap<String, String>) -> Result<(), String> {
    if texts.len() > MAX_TITLE_LANGUAGES {
        return Err(format!("descriptions holds at most {MAX_TITLE_LANGUAGES} languages"));
    }
    for (language, text) in texts {
        let language_ok = (2..=5).contains(&language.len())
            && language.chars().all(|c| c.is_ascii_lowercase() || c == '-');
        if !language_ok {
            return Err(format!("\"{language}\" is not a language code"));
        }
        if text.trim().is_empty() || text.chars().count() > MAX_DESCRIPTION {
            return Err(format!("descriptions must be 1-{MAX_DESCRIPTION} characters"));
        }
    }
    Ok(())
}

fn is_valid_command_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 32
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginManifest {
    pub id: String,
    pub name: String,
    /// The name in other interface languages (`{"ru": "..."}`); `name` is used
    /// for any language not listed. A browser that does not know this field
    /// ignores it and shows `name`.
    #[serde(default)]
    pub names: std::collections::BTreeMap<String, String>,
    pub version: String,
    #[serde(default)]
    pub description: String,
    /// As `names`, for `description`.
    #[serde(default)]
    pub descriptions: std::collections::BTreeMap<String, String>,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub min_browser_version: Option<String>,
    #[serde(default)]
    pub permissions: Vec<PluginPermission>,
    #[serde(default)]
    pub background: Option<BackgroundEntry>,
    #[serde(default)]
    pub content_scripts: Vec<ContentScriptEntry>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub ui: Option<UiEntry>,
}

/// A plugin id is used verbatim as a directory name (`plugins/<id>/`) and as
/// part of a webview label (`plugin-bg-<id>`, see `spawn_plugin_background`
/// in `commands/plugins.rs`) — restricting it to a small safe charset avoids
/// both path traversal and invalid webview labels.
pub fn is_valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// True for a plain file name that stays inside the plugin's own directory.
///
/// Every manifest-supplied path (`background.script`, `contentScripts[].js`,
/// `icon`) is `join`ed onto `plugins/<id>/` and then read straight off disk —
/// and in the content-script case the bytes read are `eval()`ed into the
/// page. Without this check a manifest could name `../../../../secrets.txt`
/// (or an absolute path, which `Path::join` silently *replaces* the whole
/// base with) and have arbitrary local files read and executed inside a web
/// page's JS realm, where a content script can trivially exfiltrate them.
/// `install` only ever copies a flat set of files into the plugin directory,
/// so a legitimate manifest never needs a separator at all.
pub fn is_safe_relative_file(path: &str) -> bool {
    crate::safe_name::is_plain_file_name(path)
}

impl PluginManifest {
    pub fn validate(&self) -> Result<(), String> {
        if !is_valid_id(&self.id) {
            return Err("plugin id must be 1-64 characters of [a-zA-Z0-9-_]".to_string());
        }
        if self.name.trim().is_empty() {
            return Err("plugin name must not be empty".to_string());
        }
        check_titles(&self.names)?;
        check_descriptions(&self.descriptions)?;
        if semver_parts(&self.version).is_none() {
            return Err(format!(
                "plugin version \"{}\" is not valid semver",
                self.version
            ));
        }
        if self.background.is_none() && self.content_scripts.is_empty() {
            return Err(
                "plugin must declare a background script or at least one content script"
                    .to_string(),
            );
        }
        if let Some(bg) = &self.background {
            if !is_safe_relative_file(&bg.script) {
                return Err(format!(
                    "background.script \"{}\" must be a plain file name inside the plugin directory",
                    bg.script
                ));
            }
        }
        if let Some(icon) = &self.icon {
            if !is_safe_relative_file(icon) {
                return Err(format!(
                    "icon \"{icon}\" must be a plain file name inside the plugin directory"
                ));
            }
        }
        if let Some(ui) = &self.ui {
            self.validate_ui(ui)?;
        }
        for cs in &self.content_scripts {
            if cs.matches.is_empty() {
                return Err(
                    "each contentScripts entry needs at least one match pattern".to_string()
                );
            }
            for pattern in &cs.matches {
                if !is_valid_match_pattern(pattern) {
                    return Err(format!(
                        "match pattern \"{pattern}\" must look like \"*://*.example.com/*\" \
                         (scheme *|http|https, host * or *.suffix or a literal name)"
                    ));
                }
            }
            if cs.js.is_empty() {
                return Err("each contentScripts entry needs at least one js file".to_string());
            }
            for js in &cs.js {
                if !is_safe_relative_file(js) {
                    return Err(format!(
                        "contentScripts js entry \"{js}\" must be a plain file name inside the plugin directory"
                    ));
                }
            }
        }
        Ok(())
    }

    fn validate_ui(&self, ui: &UiEntry) -> Result<(), String> {
        if !self.permissions.contains(&PluginPermission::Ui) {
            return Err("\"ui\" needs the \"ui\" permission".to_string());
        }
        if let Some(page) = &ui.page {
            if !is_safe_relative_file(page) || !page.ends_with(".html") {
                return Err(format!(
                    "ui.page \"{page}\" must be a plain .html file name inside the plugin directory"
                ));
            }
        }
        if let Some(button) = &ui.toolbar_button {
            if button.title.trim().is_empty() || button.title.chars().count() > MAX_UI_TEXT {
                return Err("ui.toolbarButton.title must be 1-80 characters".to_string());
            }
            check_titles(&button.titles)?;
            if let Some(icon) = &button.icon {
                if !is_safe_relative_file(icon) {
                    return Err(format!(
                        "ui.toolbarButton.icon \"{icon}\" must be a plain file name inside the plugin directory"
                    ));
                }
            }
        }
        if ui.extra_buttons.len() > MAX_EXTRA_BUTTONS {
            return Err(format!("ui.extraButtons holds at most {MAX_EXTRA_BUTTONS} entries"));
        }
        for button in &ui.extra_buttons {
            if !ui.commands.iter().any(|c| c.id == button.command) {
                return Err(format!(
                    "ui.extraButtons command \"{}\" is not one of ui.commands",
                    button.command
                ));
            }
            if button.action != ButtonAction::Command && ui.page.is_none() {
                return Err("an extraButtons popup or view needs ui.page".to_string());
            }
            if button.title.trim().is_empty() || button.title.chars().count() > MAX_UI_TEXT {
                return Err("ui.extraButtons titles must be 1-80 characters".to_string());
            }
            check_titles(&button.titles)?;
            if let Some(icon) = &button.icon {
                if !is_safe_relative_file(icon) {
                    return Err(format!(
                        "ui.extraButtons icon \"{icon}\" must be a plain file name inside the plugin directory"
                    ));
                }
            }
        }
        if ui.commands.len() > MAX_UI_COMMANDS {
            return Err(format!("ui.commands holds at most {MAX_UI_COMMANDS} entries"));
        }
        let mut seen = std::collections::HashSet::new();
        for command in &ui.commands {
            if !is_valid_command_id(&command.id) {
                return Err(format!(
                    "ui command id \"{}\" must be 1-32 characters of [a-z0-9-]",
                    command.id
                ));
            }
            if !seen.insert(command.id.as_str()) {
                return Err(format!("ui command id \"{}\" is used twice", command.id));
            }
            if command.title.trim().is_empty() || command.title.chars().count() > MAX_UI_TEXT {
                return Err("ui command titles must be 1-80 characters".to_string());
            }
            check_titles(&command.titles)?;
        }
        if !ui.context_menu.is_empty() && !self.permissions.contains(&PluginPermission::ContextMenu) {
            return Err("\"ui.contextMenu\" needs the \"context_menu\" permission".to_string());
        }
        if ui.context_menu.len() > MAX_CONTEXT_MENU_ITEMS {
            return Err(format!("ui.contextMenu holds at most {MAX_CONTEXT_MENU_ITEMS} entries"));
        }
        for item in &ui.context_menu {
            if !ui.commands.iter().any(|c| c.id == item.command) {
                return Err(format!(
                    "ui.contextMenu command \"{}\" is not one of ui.commands",
                    item.command
                ));
            }
            if item.title.trim().is_empty() || item.title.chars().count() > MAX_UI_TEXT {
                return Err("ui.contextMenu titles must be 1-80 characters".to_string());
            }
            check_titles(&item.titles)?;
            // Places this browser does not know are ignored, not counted.
            let mut seen_contexts = std::collections::HashSet::new();
            let known = || item.contexts.iter().filter(|c| **c != MenuContext::Unknown);
            if item.contexts.is_empty() || !known().all(|c| seen_contexts.insert(*c)) {
                return Err("ui.contextMenu contexts must list each of page, link, selection at most once, and at least one".to_string());
            }
        }
        Ok(())
    }

    /// `None` means "compatible" (no `minBrowserVersion` declared).
    pub fn is_compatible_with(&self, app_version: &str) -> bool {
        let Some(min) = &self.min_browser_version else {
            return true;
        };
        match (semver_parts(min), semver_parts(app_version)) {
            (Some(min), Some(app)) => app >= min,
            _ => false,
        }
    }
}

/// The `minBrowserVersion` a plugin.json asks for, if it is newer than
/// `app_version`. Read from the raw text *before* the manifest is parsed in
/// full: a plugin written for a newer browser may use things this one cannot
/// parse, and "needs a newer browser" is the answer worth giving, not a parse
/// error about whichever new field came first.
pub fn requires_newer_browser(raw: &str, app_version: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(raw.trim_start_matches('\u{feff}')).ok()?;
    let min = value.get("minBrowserVersion")?.as_str()?;
    match (semver_parts(min), semver_parts(app_version)) {
        (Some(min_parts), Some(app_parts)) if app_parts >= min_parts => None,
        _ => Some(min.to_string()),
    }
}

/// Whether `candidate` is an older version than `installed`. A version that is
/// not `x.y.z` is never called older: this is a guard, not a reason to refuse
/// what cannot be compared.
pub fn is_older_version(candidate: &str, installed: &str) -> bool {
    match (semver_parts(candidate), semver_parts(installed)) {
        (Some(candidate), Some(installed)) => candidate < installed,
        _ => false,
    }
}

fn semver_parts(v: &str) -> Option<(u32, u32, u32)> {
    let mut parts = v.trim().split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

/// Splits a `<scheme>://<host><path>` match pattern into its three parts, or
/// `None` if it isn't shaped like one. A pattern with no path at all
/// (`"*://example.com"`) is read as `"/*"` — every path on that host — rather
/// than rejected, since that's the only thing such a pattern could sensibly
/// mean.
fn split_pattern(pattern: &str) -> Option<(&str, &str, &str)> {
    let (scheme, rest) = pattern.split_once("://")?;
    if scheme.is_empty() || rest.is_empty() {
        return None;
    }
    Some(match rest.find('/') {
        Some(i) => (scheme, &rest[..i], &rest[i..]),
        None => (scheme, rest, "/*"),
    })
}

/// True if `pattern` is a match pattern this matcher can reason about.
///
/// Enforced at install time (`PluginManifest::validate`) so a manifest can't
/// carry something that silently matches nothing — or, worse, something a
/// future looser matcher might read more broadly than the plugin's author
/// (or the user approving it) understood. The host must be `*`, `*.suffix`,
/// or a literal name: a `*` anywhere else in the host is rejected outright
/// rather than quietly treated as a literal character.
pub fn is_valid_match_pattern(pattern: &str) -> bool {
    let Some((scheme, host, _path)) = split_pattern(pattern) else {
        return false;
    };
    if scheme != "*" && scheme != "http" && scheme != "https" {
        return false;
    }
    if host == "*" {
        return true;
    }
    let bare = host.strip_prefix("*.").unwrap_or(host);
    !bare.is_empty() && !bare.contains('*') && !bare.contains('/')
}

/// Whether `url` is in scope for a manifest `matches` pattern
/// (`"*://*.example.com/*"` style — the same shape as Chrome's match
/// patterns).
///
/// Each part of the URL is compared against the corresponding part of the
/// pattern *separately*, after really parsing the URL. The previous version
/// ran one un-anchored substring walk over the whole URL string, which meant
/// a pattern's segments could be satisfied by text appearing anywhere at all
/// — `https://evil.example/#.example.com/` matched `*://*.example.com/*`,
/// because `://` was found in `https://` and `.example.com/` in the fragment.
/// Any site could therefore serve itself another plugin's content script and,
/// since `plugin_bridge_send` gates on this very function, talk to that
/// plugin's background page (and through it to `tabs`/`storage`).
///
/// Rules, matching Chrome's:
///
/// * scheme — `*` means http/https only, never a local scheme; otherwise an
///   exact (case-insensitive) match;
/// * host — `*` matches any host, `*.example.com` matches `example.com` and
///   its subdomains *on a label boundary* (so not `notexample.com`), and
///   anything else must be the host exactly;
/// * path — glob-matched with `*` wildcards, anchored at both ends, against
///   the path plus query string (never the fragment, which is not sent to
///   the server and is fully attacker-controlled on any URL).
pub fn url_matches_pattern(url: &str, pattern: &str) -> bool {
    let Ok(parsed) = tauri::Url::parse(url) else {
        return false;
    };
    let Some((scheme_pat, host_pat, path_pat)) = split_pattern(pattern) else {
        return false;
    };

    let scheme_ok = match scheme_pat {
        "*" => matches!(parsed.scheme(), "http" | "https"),
        other => other.eq_ignore_ascii_case(parsed.scheme()),
    };
    if !scheme_ok {
        return false;
    }

    let Some(host) = parsed.host_str() else {
        return false;
    };
    let host = host.to_ascii_lowercase();
    let host_pat = host_pat.to_ascii_lowercase();
    let host_ok = if host_pat == "*" {
        true
    } else if let Some(suffix) = host_pat.strip_prefix("*.") {
        host == suffix || host.ends_with(&format!(".{suffix}"))
    } else {
        host == host_pat
    };
    if !host_ok {
        return false;
    }

    let mut path = parsed.path().to_string();
    if let Some(query) = parsed.query() {
        path.push('?');
        path.push_str(query);
    }
    glob_matches(&path, path_pat)
}

/// `*`-glob match anchored at *both* ends — `text` must be consumed
/// entirely, so a trailing pattern segment can't be satisfied by matching
/// somewhere in the middle.
fn glob_matches(text: &str, pattern: &str) -> bool {
    let mut parts = pattern.split('*');
    let Some(first) = parts.next() else {
        return false;
    };
    if !text.starts_with(first) {
        return false;
    }
    let mut pos = first.len();

    let rest: Vec<&str> = parts.collect();
    if rest.is_empty() {
        return pos == text.len();
    }
    let last = rest.len() - 1;
    for (i, seg) in rest.iter().enumerate() {
        if i == last {
            return seg.is_empty() || (text.len() >= pos + seg.len() && text[pos..].ends_with(seg));
        }
        if seg.is_empty() {
            continue;
        }
        match text[pos..].find(seg) {
            Some(idx) => pos += idx + seg.len(),
            None => return false,
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_older_release_is_told_from_a_newer_or_equal_one() {
        assert!(is_older_version("1.0.0", "1.0.1"));
        assert!(is_older_version("1.9.9", "2.0.0"));
        assert!(!is_older_version("1.0.1", "1.0.1"));
        assert!(!is_older_version("2.0.0", "1.9.9"));
        // Cannot be compared: not called older.
        assert!(!is_older_version("one", "1.0.0"));
        assert!(!is_older_version("1.0.0", "unknown"));
    }

    #[test]
    fn matches_the_host_it_was_scoped_to() {
        assert!(url_matches_pattern(
            "https://www.example.com/a/b?c=1",
            "*://*.example.com/*"
        ));
        assert!(url_matches_pattern(
            "https://example.com/",
            "*://*.example.com/*"
        ));
        assert!(url_matches_pattern(
            "http://example.com/x",
            "http://example.com/*"
        ));
    }

    /// The un-anchored-substring bypass this matcher was rewritten for: any
    /// attacker-controlled URL could satisfy a pattern's segments out of the
    /// query string or fragment and pull in another plugin's content script.
    #[test]
    fn pattern_text_appearing_elsewhere_in_the_url_does_not_match() {
        for url in [
            "https://evil.example/#.example.com/",
            "https://evil.example/?next=.example.com/",
            "https://evil.example/.example.com/",
            "https://evil.example/#https://example.com/",
        ] {
            assert!(
                !url_matches_pattern(url, "*://*.example.com/*"),
                "{url} matched a pattern it has no business matching"
            );
        }
    }

    #[test]
    fn subdomain_wildcard_respects_label_boundaries() {
        assert!(!url_matches_pattern(
            "https://notexample.com/",
            "*://*.example.com/*"
        ));
        assert!(!url_matches_pattern(
            "https://example.com.evil.test/",
            "*://*.example.com/*"
        ));
    }

    /// `*` as a scheme is the web, not "any scheme at all" — a content
    /// script must never land on the app's own pages.
    #[test]
    fn scheme_wildcard_covers_only_http_and_https() {
        assert!(!url_matches_pattern(
            "tauri://localhost/newtab.html",
            "*://*/*"
        ));
        assert!(!url_matches_pattern("file:///C:/secret.txt", "*://*/*"));
        assert!(url_matches_pattern("http://anything.test/x", "*://*/*"));
    }

    #[test]
    fn path_glob_is_anchored_at_both_ends() {
        assert!(url_matches_pattern(
            "https://a.test/docs/x",
            "https://a.test/docs/*"
        ));
        assert!(!url_matches_pattern(
            "https://a.test/other",
            "https://a.test/docs/*"
        ));
        assert!(url_matches_pattern(
            "https://a.test/p/edit",
            "https://a.test/*/edit"
        ));
        assert!(!url_matches_pattern(
            "https://a.test/p/edit/more",
            "https://a.test/*/edit"
        ));
        assert!(url_matches_pattern(
            "https://a.test/only",
            "https://a.test/only"
        ));
        assert!(!url_matches_pattern(
            "https://a.test/only/more",
            "https://a.test/only"
        ));
    }

    #[test]
    fn query_string_is_matchable_but_the_fragment_is_not() {
        assert!(url_matches_pattern(
            "https://a.test/s?q=hello",
            "https://a.test/s?q=*"
        ));
        assert!(!url_matches_pattern(
            "https://a.test/s#q=hello",
            "https://a.test/s?q=*"
        ));
    }

    #[test]
    fn garbage_patterns_and_urls_match_nothing() {
        assert!(!url_matches_pattern("https://a.test/", "example.com"));
        assert!(!url_matches_pattern("https://a.test/", ""));
        assert!(!url_matches_pattern("not a url", "*://*/*"));
    }

    #[test]
    fn validation_accepts_ordinary_patterns_and_rejects_odd_hosts() {
        assert!(is_valid_match_pattern("*://*.example.com/*"));
        assert!(is_valid_match_pattern("https://example.com/path/*"));
        assert!(is_valid_match_pattern("*://*/*"));

        assert!(!is_valid_match_pattern("*://ex*ple.com/*"));
        assert!(!is_valid_match_pattern("file://*/*"));
        assert!(!is_valid_match_pattern("javascript://*/*"));
        assert!(!is_valid_match_pattern("example.com/*"));
        assert!(!is_valid_match_pattern(""));
    }

    #[test]
    fn manifest_validation_rejects_a_malformed_match_pattern() {
        let manifest = PluginManifest {
            id: "p1".into(),
            name: "P".into(),
            names: Default::default(),
            descriptions: Default::default(),
            version: "1.0.0".into(),
            description: String::new(),
            author: String::new(),
            min_browser_version: None,
            permissions: vec![],
            background: None,
            content_scripts: vec![ContentScriptEntry {
                matches: vec!["*://ex*ple.com/*".into()],
                js: vec!["cs.js".into()],
                run_at: RunAt::DocumentEnd,
            }],
            icon: None,
            ui: None,
        };
        assert!(manifest.validate().is_err());
    }

    fn ui_manifest(ui: UiEntry, permissions: Vec<PluginPermission>) -> PluginManifest {
        PluginManifest {
            id: "p1".into(),
            name: "P".into(),
            names: Default::default(),
            descriptions: Default::default(),
            version: "1.0.0".into(),
            description: String::new(),
            author: String::new(),
            min_browser_version: None,
            permissions,
            background: Some(BackgroundEntry {
                script: "background.js".into(),
            }),
            content_scripts: vec![],
            icon: None,
            ui: Some(ui),
        }
    }

    fn command(id: &str) -> UiCommand {
        UiCommand {
            id: id.into(),
            title: "Do it".into(),
            takes_text: false,
            titles: Default::default(),
        }
    }

    #[test]
    fn localized_titles_are_checked() {
        let with = |titles: &[(&str, &str)]| UiEntry {
            commands: vec![UiCommand {
                titles: titles.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
                ..command("a")
            }],
            ..Default::default()
        };
        let ok = ui_manifest(with(&[("ru", "Сделать")]), vec![PluginPermission::Ui]);
        assert!(ok.validate().is_ok());
        for bad in [&[("RU", "x")][..], &[("ru", "")][..], &[("r", "x")][..]] {
            assert!(ui_manifest(with(bad), vec![PluginPermission::Ui]).validate().is_err());
        }
        let many: Vec<(String, String)> = (0..=MAX_TITLE_LANGUAGES)
            .map(|i| (format!("l{}", (b'a' + i as u8) as char), "x".to_string()))
            .collect();
        let many_refs: Vec<(&str, &str)> = many.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
        assert!(ui_manifest(with(&many_refs), vec![PluginPermission::Ui]).validate().is_err());
    }

    #[test]
    fn names_and_descriptions_in_other_languages_are_checked() {
        let with = |names: &[(&str, &str)], descriptions: &[(&str, &str)]| {
            let mut manifest = ui_manifest(UiEntry::default(), vec![]);
            manifest.ui = None;
            manifest.names = names.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
            manifest.descriptions = descriptions.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
            manifest
        };
        assert!(with(&[("ru", "Дашборд")], &[("ru", "Текст"), ("en", "Text")]).validate().is_ok());
        for bad in [&[("RU", "x")][..], &[("ru", "")][..], &[("r", "x")][..]] {
            assert!(with(bad, &[]).validate().is_err());
            assert!(with(&[], bad).validate().is_err());
        }
        let long_name = "x".repeat(81);
        let long_text = "x".repeat(301);
        assert!(with(&[("ru", long_name.as_str())], &[]).validate().is_err());
        assert!(with(&[], &[("ru", long_text.as_str())]).validate().is_err());
        // A manifest written before these fields existed still parses.
        let old: PluginManifest = serde_json::from_str(
            r#"{ "id": "p1", "name": "P", "version": "1.0.0", "background": { "script": "b.js" } }"#,
        )
        .unwrap();
        assert!(old.names.is_empty() && old.descriptions.is_empty());
    }

    #[test]
    fn ui_without_the_ui_permission_is_refused() {
        let ui = UiEntry {
            page: Some("page.html".into()),
            ..Default::default()
        };
        assert!(ui_manifest(ui.clone(), vec![]).validate().is_err());
        assert!(ui_manifest(ui, vec![PluginPermission::Ui]).validate().is_ok());
    }

    #[test]
    fn ui_files_must_be_plain_names() {
        for page in ["../page.html", "sub/page.html", "C:\\page.html", "page.js", ""] {
            let ui = UiEntry {
                page: Some(page.into()),
                ..Default::default()
            };
            assert!(
                ui_manifest(ui, vec![PluginPermission::Ui]).validate().is_err(),
                "{page:?} was accepted as ui.page"
            );
        }
        let ui = UiEntry {
            toolbar_button: Some(ToolbarButton {
                icon: Some("../icon.svg".into()),
                title: "Stash".into(),
                titles: Default::default(),
            }),
            ..Default::default()
        };
        assert!(ui_manifest(ui, vec![PluginPermission::Ui]).validate().is_err());
    }

    #[test]
    fn ui_commands_are_bounded_and_unique() {
        let twice = UiEntry {
            commands: vec![command("a"), command("a")],
            ..Default::default()
        };
        assert!(ui_manifest(twice, vec![PluginPermission::Ui]).validate().is_err());

        let bad_id = UiEntry {
            commands: vec![command("Bad Id")],
            ..Default::default()
        };
        assert!(ui_manifest(bad_id, vec![PluginPermission::Ui]).validate().is_err());

        let many = UiEntry {
            commands: (0..=MAX_UI_COMMANDS).map(|i| command(&format!("c{i}"))).collect(),
            ..Default::default()
        };
        assert!(ui_manifest(many, vec![PluginPermission::Ui]).validate().is_err());
    }

    #[test]
    fn what_a_newer_browser_offers_does_not_stop_the_plugin_loading() {
        let entry: UiEntry = serde_json::from_str(
            r#"{
              "page": "page.html",
              "extraButtons": [
                { "command": "a", "title": "A", "action": "teleport", "placement": "sidebar-of-the-future" }
              ],
              "commands": [{ "id": "a", "title": "A" }],
              "contextMenu": [
                { "command": "a", "title": "A", "contexts": ["image", "link"] }
              ]
            }"#,
        )
        .expect("a manifest with things this build does not know still parses");
        // Each unknown value falls back to the plain thing.
        assert!(entry.extra_buttons[0].action == ButtonAction::Command);
        assert!(entry.extra_buttons[0].placement == ButtonPlacement::Toolbar);
        // The place it does not know is kept as `Unknown`, and the one it does is still there.
        assert!(entry.context_menu[0].contexts.contains(&MenuContext::Unknown));
        assert!(entry.context_menu[0].contexts.contains(&MenuContext::Link));
        // And the whole thing is still a valid manifest here.
        let manifest = ui_manifest(entry, vec![PluginPermission::Ui, PluginPermission::ContextMenu]);
        assert!(manifest.validate().is_ok());
        // The known values are not mistaken for the fallback.
        let known: ExtraButton = serde_json::from_str(
            r#"{ "command": "a", "title": "A", "action": "view", "placement": "tabsStart" }"#,
        )
        .unwrap();
        assert!(known.action == ButtonAction::View);
        assert!(known.placement == ButtonPlacement::TabsStart);
    }

    #[test]
    fn a_plugin_that_needs_a_newer_browser_is_told_so_before_it_is_parsed() {
        // A permission this build has never heard of would fail the full parse;
        // the version check comes first and gives the answer worth giving.
        let raw = r#"{ "id": "x", "minBrowserVersion": "0.9.0", "permissions": ["something-new"] }"#;
        assert_eq!(requires_newer_browser(raw, "0.2.0").as_deref(), Some("0.9.0"));
        assert_eq!(requires_newer_browser(raw, "0.9.0"), None);
        assert_eq!(requires_newer_browser(raw, "1.0.0"), None);
        // No minimum, or not a version we can read as one: nothing is claimed
        // here (the full validation judges the second).
        assert_eq!(requires_newer_browser(r#"{ "id": "x" }"#, "0.2.0"), None);
        assert_eq!(requires_newer_browser("not json", "0.2.0"), None);
        assert_eq!(requires_newer_browser("\u{feff}{ \"minBrowserVersion\": \"3.0.0\" }", "0.2.0").as_deref(), Some("3.0.0"));
    }

    fn menu_item(command: &str, contexts: Vec<MenuContext>) -> ContextMenuItem {
        ContextMenuItem {
            command: command.into(),
            title: "Save it".into(),
            titles: Default::default(),
            contexts,
        }
    }

    #[test]
    fn context_menu_items_need_their_permission_and_a_declared_command() {
        let ui = |items: Vec<ContextMenuItem>| UiEntry {
            commands: vec![command("a")],
            context_menu: items,
            ..Default::default()
        };
        let both = vec![PluginPermission::Ui, PluginPermission::ContextMenu];
        let good = vec![menu_item("a", vec![MenuContext::Link, MenuContext::Selection])];
        assert!(ui_manifest(ui(good.clone()), both.clone()).validate().is_ok());
        // Without the permission the declaration is refused, not ignored.
        assert!(ui_manifest(ui(good), vec![PluginPermission::Ui]).validate().is_err());
        // A command the plugin never declared.
        let unknown = vec![menu_item("zzz", vec![MenuContext::Page])];
        assert!(ui_manifest(ui(unknown), both.clone()).validate().is_err());
        // No place to appear, or the same place twice.
        for contexts in [vec![], vec![MenuContext::Link, MenuContext::Link]] {
            let item = vec![menu_item("a", contexts)];
            assert!(ui_manifest(ui(item), both.clone()).validate().is_err());
        }
        // Bounded.
        let many: Vec<ContextMenuItem> = (0..=MAX_CONTEXT_MENU_ITEMS)
            .map(|_| menu_item("a", vec![MenuContext::Page]))
            .collect();
        assert!(ui_manifest(ui(many), both).validate().is_err());
    }
}
