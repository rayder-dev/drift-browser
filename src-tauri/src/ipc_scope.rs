//! Per-page scoping of app commands invoked from inside a tab.
//!
//! Tauri's ACL (capabilities/) decides which *webview* may call which command,
//! but for local content it cannot see which page is asking: the origin it
//! resolves against is `Origin::Local`, with no URL. Every internal page
//! (New Tab, History, Settings, Site Permissions...) loads into the same kind
//! of `tab-<id>` webview, so the best `capabilities/internal-pages.json` can
//! do is the union of what all of them need — which would still let a script
//! on the New Tab page read every cookie on the machine through the Site
//! Permissions page's commands.
//!
//! This narrows that union to the one page the tab is actually showing, using
//! the table in `ipc-scope.json` (page asset path -> commands its bundle can
//! invoke). The page is taken from `Webview::url()` — WebView2's `Source`, the
//! committed top-level document — never from anything the page says about
//! itself. That is the right document to ask about: an app page cannot be
//! framed (`frame-ancestors 'none'`), remote frames cannot reach app commands
//! at all (no remote capability grants them), and until a navigation commits
//! the old page's scripts keep the old page's scope while the new page's
//! scripts only start running after it.
//!
//! Only `tab-*` webviews are narrowed here; the chrome (`main`), the overlay
//! and plugin background webviews are already fully scoped by their own
//! capabilities, since each has a label of its own.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use tauri::{Runtime, Webview};

/// The table itself; regenerated from the page bundles by
/// `npm run check:ipc -- --write`.
const SCOPE_JSON: &str = include_str!("../ipc-scope.json");

fn scope() -> &'static HashMap<String, HashSet<String>> {
    static SCOPE: OnceLock<HashMap<String, HashSet<String>>> = OnceLock::new();
    SCOPE.get_or_init(|| serde_json::from_str(SCOPE_JSON).expect("ipc-scope.json is valid"))
}

/// Whether `command` may run for a caller in `webview`. `Err` carries the
/// rejection message.
pub fn check<R: Runtime>(command: &str, webview: &Webview<R>) -> Result<(), String> {
    if !webview.label().starts_with("tab-") {
        return Ok(());
    }
    let url = webview
        .url()
        .map_err(|e| format!("command {command} refused: tab URL unavailable ({e})"))?;
    check_page(command, &url)
}

fn check_page(command: &str, url: &tauri::Url) -> Result<(), String> {
    let on_app_origin = url.host_str().is_some_and(crate::url_policy::is_app_host);
    let allowed = on_app_origin
        && scope()
            .get(url.path())
            .is_some_and(|commands| commands.contains(command));
    if allowed {
        Ok(())
    } else {
        Err(format!("command {command} not allowed from {}", url.path()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(path: &str) -> tauri::Url {
        tauri::Url::parse(&format!("http://tauri.localhost{path}")).unwrap()
    }

    #[test]
    fn a_page_reaches_its_own_commands() {
        assert!(check_page("list_site_cookies", &page("/permissions.html")).is_ok());
        assert!(check_page("restore_profile_backup", &page("/settings.html")).is_ok());
        assert!(check_page("get_history", &page("/history.html")).is_ok());
    }

    #[test]
    fn a_page_does_not_reach_another_pages_commands() {
        assert!(check_page("list_site_cookies", &page("/newtab.html")).is_err());
        assert!(check_page("save_site_cookie", &page("/history.html")).is_err());
        assert!(check_page("restore_profile_backup", &page("/permissions.html")).is_err());
        assert!(check_page("unlock_hidden_bookmarks", &page("/settings.html")).is_err());
    }

    /// A plugin's page sits in a frame whose own shell holds three commands.
    /// Everything else a plugin can do belongs to its background page and to
    /// the window chrome, and no page shown in a tab may reach it.
    #[test]
    fn a_plugin_page_reaches_only_its_shell_commands() {
        for command in ["plugin_page_info", "plugin_page_storage_get", "plugin_page_send"] {
            assert!(check_page(command, &page("/plugin-page.html")).is_ok(), "{command}");
            assert!(check_page(command, &page("/plugins.html")).is_err(), "{command}");
            assert!(check_page(command, &page("/newtab.html")).is_err(), "{command}");
        }
        for command in [
            "plugin_tabs_snapshot",
            "plugin_tabs_open",
            "plugin_tabs_close",
            "plugin_open_page",
            "plugin_open_popup",
            "plugin_close_popup",
            "plugin_bookmarks_get",
            "plugin_bookmark_folders_get",
            "plugin_bookmarks_add",
            "plugin_bookmarks_remove",
            "plugin_bookmarks_rename",
            "plugin_history_search",
            "plugin_history_remove",
            "plugin_downloads_list",
            "plugin_downloads_control",
            "plugin_notify",
            "plugin_set_button",
            "plugin_set_palette_items",
            "plugin_legacy_stashes",
            "plugin_storage_set",
            "plugin_bridge_reply",
            "plugin_frontend_reply",
            "list_plugin_ui",
            "run_plugin_command",
        ] {
            for path in ["/plugin-page.html", "/plugins.html", "/newtab.html", "/settings.html"] {
                assert!(
                    check_page(command, &page(path)).is_err(),
                    "{command} reachable from {path}"
                );
            }
        }
    }

    #[test]
    fn query_strings_do_not_change_the_page() {
        let url = tauri::Url::parse("http://tauri.localhost/newtab.html?incognito=1").unwrap();
        assert!(check_page("get_new_tab_shortcuts", &url).is_ok());
    }

    #[test]
    fn unknown_paths_and_other_hosts_get_nothing() {
        assert!(check_page("get_settings", &page("/")).is_err());
        assert!(check_page("get_settings", &page("/index.html")).is_err());
        let remote = tauri::Url::parse("https://example.com/settings.html").unwrap();
        assert!(check_page("get_settings", &remote).is_err());
    }

    /// The Tauri capability for `tab-*` must grant exactly the union of this
    /// table: a command missing there is refused before this gate runs, and
    /// one extra there is a grant no page was meant to have.
    #[test]
    fn internal_pages_capability_matches_the_table() {
        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/internal-pages.json")).unwrap();
        let granted: HashSet<String> = capability["permissions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| {
                p.as_str()
                    .unwrap()
                    .strip_prefix("allow-")
                    .expect("internal-pages grants only allow-* app permissions")
                    .replace('-', "_")
            })
            .collect();
        let union: HashSet<String> = scope().values().flatten().cloned().collect();
        assert_eq!(granted, union);
    }

    /// The app ACL manifest (build.rs) must name every registered command:
    /// a command left out has no `allow-*` permission to grant and is refused
    /// from every webview.
    /// Every command the page-bridge plugin handles must also be in its
    /// permission list in build.rs, or every page's call is refused by the
    /// ACL -- which is how full-text history indexing, RSS detection and the
    /// storage figure quietly stopped working.
    #[test]
    fn every_page_bridge_handler_is_permitted() {
        let lib = include_str!("lib.rs");
        let build = include_str!("../build.rs");
        let start = lib.find("Builder::new(\"page-bridge\")").expect("plugin");
        let handlers = &lib[start..];
        let handlers = &handlers[handlers.find("generate_handler![").expect("handler") + 18..];
        let handlers = &handlers[..handlers.find("])").expect("end")];
        let perms_start = build.find("\"page-bridge\"").expect("build plugin");
        let perms = &build[perms_start..];
        let perms = &perms[..perms.find("])").expect("end")];
        let missing: Vec<&str> = handlers
            .split(|c: char| c == ',' || c.is_whitespace())
            .map(str::trim)
            .filter(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_lowercase() || c == '_'))
            .filter(|n| !perms.contains(&format!("\"{n}\"")))
            .collect();
        assert!(missing.is_empty(), "page-bridge commands without permission: {missing:?}");
    }

    #[test]
    fn app_manifest_lists_every_command() {
        let lib = include_str!("lib.rs");
        let start = lib
            .find("let app_commands = typed_handler(tauri::generate_handler![")
            .expect("app invoke handler");
        let body = &lib[start..];
        let body = &body[body.find('[').unwrap() + 1..body.find("]);").unwrap()];
        let registered: HashSet<&str> = body
            .lines()
            .map(str::trim)
            .filter(|l| !l.starts_with("#[") && !l.starts_with("//"))
            .flat_map(|l| l.split(','))
            .map(|name| name.trim().rsplit("::").next().unwrap_or(""))
            .filter(|name| !name.is_empty())
            .collect();

        let build = include_str!("../build.rs");
        let start = build.find("const APP_COMMANDS").unwrap();
        let body = &build[start..];
        let body = &body[body.find("= &[").unwrap() + 4..body.find("];").unwrap()];
        let declared: HashSet<&str> = body
            .split(',')
            .map(|s| s.trim().trim_matches('"'))
            .filter(|s| !s.is_empty())
            .collect();

        assert_eq!(registered, declared);
    }
}
