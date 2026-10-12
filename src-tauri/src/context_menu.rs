use webview2_com::take_pwstr;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, ICoreWebView2ContextMenuItem, ICoreWebView2ContextMenuItemCollection,
    ICoreWebView2Environment9, ICoreWebView2_11, ICoreWebView2_2,
    COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND, COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR,
    COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SUBMENU,
};
use webview2_com::{ContextMenuRequestedEventHandler, CustomItemSelectedEventHandler};
use windows::core::{Interface, HSTRING, PWSTR};

fn item_name_and_label(item: &ICoreWebView2ContextMenuItem) -> (String, String) {
    let mut name_pwstr = PWSTR::null();
    let _ = unsafe { item.Name(&mut name_pwstr) };
    let mut label_pwstr = PWSTR::null();
    let _ = unsafe { item.Label(&mut label_pwstr) };
    (take_pwstr(name_pwstr), take_pwstr(label_pwstr))
}

fn is_devtools_item(name: &str, label: &str) -> bool {
    let name = name.to_lowercase();
    let label = label.to_lowercase();
    name.contains("devtool")
        || name.contains("inspect")
        || label.contains("developer tool")
        || label.contains("dev tool")
        || label.contains("разработ")
}

/// Walks `collection` (recursing into submenus, e.g. "More tools") looking
/// for WebView2's built-in "Developer Tools" item and removes it wherever
/// found, returning its label so the caller can reuse it on the
/// replacement top-level item. `None` if this particular menu never had
/// one (e.g. a PDF viewer's reduced context menu).
fn extract_devtools_item(collection: &ICoreWebView2ContextMenuItemCollection) -> Option<String> {
    let mut count = 0u32;
    let _ = unsafe { collection.Count(&mut count) };
    for i in 0..count {
        let Ok(item) = (unsafe { collection.GetValueAtIndex(i) }) else {
            continue;
        };
        let (name, label) = item_name_and_label(&item);
        if is_devtools_item(&name, &label) {
            let _ = unsafe { collection.RemoveValueAtIndex(i) };
            return Some(label);
        }
        let mut kind = COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND;
        let _ = unsafe { item.Kind(&mut kind) };
        if kind == COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SUBMENU {
            if let Ok(children) = unsafe { item.Children() } {
                if let Some(label) = extract_devtools_item(&children) {
                    return Some(label);
                }
            }
        }
    }
    None
}

/// Items that belong to the engine's own browser rather than to this one:
/// its QR-code bubble and web capture, and anything that names that
/// browser, its assistant or its search engine. Each opens a piece of
/// another browser's interface; the ones this browser has of its own
/// (a QR code, screenshots) live in its toolbar.
fn is_engine_item(name: &str, label: &str) -> bool {
    let name = name.to_lowercase();
    let label = label.to_lowercase();
    name == "createqrcode"
        || name == "webcapture"
        // Says "window" and opened a tab; the browser's own three items
        // (new tab, new window, incognito window) replace it.
        || name == "openlinkinnewwindow"
        // Whole words only: a substring match also removed spelling
        // suggestions such as "knowledge" or "bring".
        || label
            .split(|c: char| !c.is_alphanumeric())
            .any(|word| matches!(word, "edge" | "copilot" | "bing"))
        || ["web capture", "веб-снимок", "qr-код", "qr code"]
            .iter()
            .any(|phrase| label.contains(phrase))
}

/// Removes every `is_engine_item` from `collection` and its submenus.
fn remove_engine_items(collection: &ICoreWebView2ContextMenuItemCollection) {
    let mut count = 0u32;
    let _ = unsafe { collection.Count(&mut count) };
    let mut i = 0u32;
    while i < count {
        let Ok(item) = (unsafe { collection.GetValueAtIndex(i) }) else {
            i += 1;
            continue;
        };
        let (name, label) = item_name_and_label(&item);
        if is_engine_item(&name, &label) {
            let _ = unsafe { collection.RemoveValueAtIndex(i) };
            count -= 1;
            continue;
        }
        let mut kind = COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND;
        let _ = unsafe { item.Kind(&mut kind) };
        if kind == COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SUBMENU {
            if let Ok(children) = unsafe { item.Children() } {
                remove_engine_items(&children);
            }
        }
        i += 1;
    }
}

/// An address a plugin may be handed from a right-click: a web page or link,
/// never something internal to the browser.
fn web_address(text: &str) -> &str {
    if text.starts_with("http://") || text.starts_with("https://") {
        text
    } else {
        ""
    }
}

/// Adds the items plugins declared in `ui.contextMenu` to the bottom of the
/// menu, under a separator, each named after the plugin that offers it. Choosing
/// one runs that plugin's command and hands it what was clicked -- the link,
/// the selected text and the page -- and only at that moment.
fn add_plugin_items(
    app: &tauri::AppHandle,
    items: &ICoreWebView2ContextMenuItemCollection,
    environment: &ICoreWebView2Environment9,
    link: &str,
    selection: &str,
    page: &str,
    russian: bool,
) {
    use crate::plugins::manifest::{MenuContext, PluginPermission};
    use tauri::Manager;

    let link = web_address(link).to_string();
    let page = web_address(page).to_string();
    let selection: String = selection.chars().take(1000).collect();

    let mut offered: Vec<(String, String, String)> = Vec::new();
    for plugin in app.state::<crate::plugins::storage::PluginsState>().list() {
        let allowed = plugin.enabled
            && plugin.granted_permissions.contains(&PluginPermission::Ui)
            && plugin.granted_permissions.contains(&PluginPermission::ContextMenu);
        let Some(ui) = plugin.manifest.ui.as_ref().filter(|_| allowed) else {
            continue;
        };
        for item in &ui.context_menu {
            let applies = item.contexts.iter().any(|context| match context {
                MenuContext::Page => true,
                MenuContext::Link => !link.is_empty(),
                MenuContext::Selection => !selection.is_empty(),
                MenuContext::Unknown => false,
            });
            if !applies {
                continue;
            }
            let title = russian
                .then(|| item.titles.get("ru"))
                .flatten()
                .unwrap_or(&item.title);
            offered.push((
                plugin.manifest.id.clone(),
                item.command.clone(),
                format!("{title} ({})", plugin.manifest.name),
            ));
        }
    }
    if offered.is_empty() {
        return;
    }

    let mut count = 0u32;
    let _ = unsafe { items.Count(&mut count) };
    if let Ok(separator) = unsafe {
        environment.CreateContextMenuItem(&HSTRING::from(""), None, COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR)
    } {
        let _ = unsafe { items.InsertValueAtIndex(count, &separator) };
        count += 1;
    }
    for (plugin_id, command, label) in offered {
        let Ok(item) = (unsafe {
            environment.CreateContextMenuItem(&HSTRING::from(label), None, COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND)
        }) else {
            continue;
        };
        let app_for_item = app.clone();
        let (link, selection, page) = (link.clone(), selection.clone(), page.clone());
        let selected = CustomItemSelectedEventHandler::create(Box::new(move |_sender, _args| {
            let window = crate::browser_window::focused(&app_for_item);
            let text = if selection.is_empty() { link.clone() } else { selection.clone() };
            let _ = crate::plugins::deliver(
                &app_for_item,
                &plugin_id,
                "plugin-command",
                &serde_json::json!({
                    "id": command,
                    "windowLabel": window,
                    "text": text,
                    "context": { "link": link, "selection": selection, "pageUrl": page },
                }),
            );
            Ok(())
        }));
        let mut token = 0i64;
        let _ = unsafe { item.add_CustomItemSelected(&selected, &mut token) };
        let _ = unsafe { items.InsertValueAtIndex(count, &item) };
        count += 1;
    }
}

/// Hooks WebView2's `ContextMenuRequested` (via `ICoreWebView2_11`) to add
/// a top-level "Developer Tools" item to the right-click menu, matching the
/// layout users expect from a real browser. Unlike a full desktop browser,
/// WebView2's *default* context menu never includes a Developer Tools
/// command at all (not even tucked inside "More tools") — apps embedding
/// WebView2 aren't expected to want end users poking at devtools by
/// default — so there is nothing to relocate here, only something to add.
/// `extract_devtools_item` is kept as a defensive first step in case some
/// page/runtime combination *does* surface a native one, so it isn't
/// duplicated.
pub fn install(webview2: &ICoreWebView2, app: tauri::AppHandle, incognito: bool) {
    let Ok(webview2_11) = webview2.cast::<ICoreWebView2_11>() else {
        return;
    };
    let webview2_for_devtools = webview2.clone();

    let handler = ContextMenuRequestedEventHandler::create(Box::new(move |_sender, args| {
        let Some(args) = args else { return Ok(()) };
        let Ok(items) = (unsafe { args.MenuItems() }) else {
            return Ok(());
        };
        let native_label = extract_devtools_item(&items);
        remove_engine_items(&items);

        let Ok(webview2_2) = webview2_for_devtools.cast::<ICoreWebView2_2>() else {
            return Ok(());
        };
        let Ok(environment) = (unsafe { webview2_2.Environment() }) else {
            return Ok(());
        };
        let Ok(environment9) = environment.cast::<ICoreWebView2Environment9>() else {
            return Ok(());
        };

        let label = match native_label {
            Some(label) if !label.is_empty() => label,
            // In the interface language, read as the menu opens: the rest of
            // WebView2's menu is already Russian, and a lone English line in
            // it read as a leftover.
            _ => crate::ui_text::tr(crate::ui_text::russian(&app), "Inspect").to_string(),
        };
        // Where the menu was opened, in the webview's raw pixels: "Inspect"
        // selects the element under that point, as Chrome's does.
        let mut location = windows::Win32::Foundation::POINT::default();
        let _ = unsafe { args.Location(&mut location) };
        let Ok(new_item) = (unsafe {
            environment9.CreateContextMenuItem(
                &HSTRING::from(label),
                None,
                COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND,
            )
        }) else {
            return Ok(());
        };

        // Opens the browser's own developer tools (the Insight panel) on the
        // element that was clicked, not WebView2's: those are left out of release builds (see Cargo.toml's
        // `tauri` features), where `OpenDevToolsWindow` does nothing and this
        // item was a line in the menu that could not be used.
        let app_for_click = app.clone();
        let click_handler =
            CustomItemSelectedEventHandler::create(Box::new(move |_sender, _args| {
                use tauri::Emitter;
                let window = crate::browser_window::focused(&app_for_click);
                let _ = app_for_click.emit_to(
                    window.as_str(),
                    "open-insight",
                    serde_json::json!({ "x": location.x, "y": location.y }),
                );
                Ok(())
            }));
        let mut click_token = 0i64;
        let _ = unsafe { new_item.add_CustomItemSelected(&click_handler, &mut click_token) };

        let mut count = 0u32;
        let _ = unsafe { items.Count(&mut count) };
        let _ = unsafe { items.InsertValueAtIndex(count, &new_item) };

        // What was right-clicked: a link, and any selected text.
        let mut link = String::new();
        let mut selection = String::new();
        let mut page = String::new();
        if let Ok(target) = unsafe { args.ContextMenuTarget() } {
            let mut page_uri = PWSTR::null();
            if unsafe { target.PageUri(&mut page_uri) }.is_ok() {
                page = take_pwstr(page_uri);
            }
            let mut has = windows::core::BOOL(0);
            if unsafe { target.HasLinkUri(&mut has) }.is_ok() && has.as_bool() {
                let mut uri = PWSTR::null();
                if unsafe { target.LinkUri(&mut uri) }.is_ok() {
                    link = take_pwstr(uri);
                }
            }
            let mut has_selection = windows::core::BOOL(0);
            if unsafe { target.HasSelection(&mut has_selection) }.is_ok() && has_selection.as_bool() {
                let mut text = PWSTR::null();
                if unsafe { target.SelectionText(&mut text) }.is_ok() {
                    selection = take_pwstr(text).trim().to_string();
                }
            }
        }

        // The browser's own link and search items, at the top as in Chrome.
        // Each asks the chrome of the focused window to act (`context-open-
        // link`, `context-search`): the chrome knows the tab and the search
        // engine.
        let russian = crate::ui_text::russian(&app);
        let tr = |s| crate::ui_text::tr(russian, s);
        let mut index = 0u32;
        let mut add = |label: String, event: &'static str, payload: serde_json::Value| {
            let Ok(item) = (unsafe {
                environment9.CreateContextMenuItem(&HSTRING::from(label), None, COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND)
            }) else {
                return;
            };
            let app_for_item = app.clone();
            let selected = CustomItemSelectedEventHandler::create(Box::new(move |_sender, _args| {
                use tauri::Emitter;
                let window = crate::browser_window::focused(&app_for_item);
                let _ = app_for_item.emit_to(window.as_str(), event, payload.clone());
                Ok(())
            }));
            let mut token = 0i64;
            let _ = unsafe { item.add_CustomItemSelected(&selected, &mut token) };
            let _ = unsafe { items.InsertValueAtIndex(index, &item) };
            index += 1;
        };
        if link.starts_with("http://") || link.starts_with("https://") {
            add(tr("Open link in new tab").to_string(), "context-open-link", serde_json::json!({ "url": link, "mode": "tab" }));
            add(tr("Open link in new window").to_string(), "context-open-link", serde_json::json!({ "url": link, "mode": "window" }));
            add(tr("Open link in incognito window").to_string(), "context-open-link", serde_json::json!({ "url": link, "mode": "incognito" }));
        }
        if !selection.is_empty() {
            let shown: String = selection.chars().take(32).collect();
            let shown = if selection.chars().count() > 32 { format!("{shown}…") } else { shown };
            add(
                format!("{} «{}»", tr("Search the web for"), shown.replace('\n', " ")),
                "context-search",
                serde_json::json!({ "text": selection }),
            );
        }
        if index > 0 {
            if let Ok(separator) = unsafe {
                environment9.CreateContextMenuItem(&HSTRING::from(""), None, COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR)
            } {
                let _ = unsafe { items.InsertValueAtIndex(index, &separator) };
            }
        }

        // What installed plugins asked to have in this menu. Not from a
        // private tab: what a plugin is handed, it may write to disk.
        if !incognito {
            add_plugin_items(&app, &items, &environment9, &link, &selection, &page, russian);
        }

        Ok(())
    }));

    let mut token = 0i64;
    let _ = unsafe { webview2_11.add_ContextMenuRequested(&handler, &mut token) };
}

#[cfg(test)]
mod tests {
    use super::is_engine_item;

    #[test]
    fn engine_items_go_but_words_that_merely_contain_a_name_stay() {
        assert!(is_engine_item("", "Search Bing for \"x\""));
        assert!(is_engine_item("", "Ask Copilot"));
        assert!(is_engine_item("", "Open in Microsoft Edge"));
        assert!(is_engine_item("createQRCode", "Create QR code for this page"));
        for suggestion in ["knowledge", "bring", "hedge", "Nothing"] {
            assert!(!is_engine_item("", suggestion), "{suggestion} was removed");
        }
    }
}
