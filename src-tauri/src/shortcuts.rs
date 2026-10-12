use std::collections::HashMap;

use parking_lot::RwLock;
use tauri::{AppHandle, Manager};
use webview2_com::AcceleratorKeyPressedEventHandler;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Controller, COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN,
    COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_MENU, VK_SHIFT};

const VK_TAB: u32 = 0x09;
const VK_F5: u32 = 0x74;
const VK_F6: u32 = 0x75;
const VK_D: u32 = 0x44;
const VK_ESCAPE: u32 = 0x1B;
const VK_F12: u32 = 0x7B;
const VK_C: u32 = 0x43;
const VK_J: u32 = 0x4A;
const VK_R: u32 = 0x52;
const VK_0: u32 = 0x30;
const VK_1: u32 = 0x31;
const VK_8: u32 = 0x38;
const VK_9: u32 = 0x39;
const VK_OEM_PLUS: u32 = 0xBB;
const VK_OEM_MINUS: u32 = 0xBD;
const VK_ADD: u32 = 0x6B;
const VK_SUBTRACT: u32 = 0x6D;

/// The 15 remappable shortcuts' defaults — action id, combo string
/// ("<key>" or "shift+<key>", Ctrl always implied). Must stay in sync with
/// `SHORTCUT_DEFS` in `src/lib/shortcuts.ts`; that file's own doc comment
/// says the same about this one.
pub const DEFAULT_SHORTCUTS: &[(&str, &str)] = &[
    ("find", "f"),
    ("print", "p"),
    ("new-tab", "t"),
    ("close-tab", "w"),
    ("next-tab", "tab"),
    ("prev-tab", "shift+tab"),
    ("focus-address-bar", "l"),
    ("bookmark-page", "d"),
    ("reopen-closed-tab", "shift+t"),
    ("zoom-in", "="),
    ("zoom-out", "-"),
    ("zoom-reset", "0"),
    ("command-palette", "k"),
    ("toggle-split", "shift+s"),
    ("toggle-reader", "shift+e"),
    ("toggle-insight", "shift+i"),
    ("hard-reload", "shift+r"),
    ("new-window", "n"),
    ("new-incognito-window", "shift+n"),
    ("history", "h"),
    ("downloads", "j"),
    ("bookmarks-manager", "shift+o"),
    ("tab-search", "shift+a"),
];

pub fn is_known_action(action: &str) -> bool {
    DEFAULT_SHORTCUTS.iter().any(|(id, _)| *id == action)
}

/// True for a combo that belongs to the fixed, non-remappable block —
/// today just Ctrl+1..9, the tab-jump shortcuts.
///
/// The Settings recorder already refuses to record one of these onto
/// another action (`isReservedCombo` in `src/lib/shortcuts.ts`), but a
/// `settings.json` edited by hand — or arriving over sync from a machine
/// where it was — bypassed the recorder entirely, and `apply_patch` only
/// checked that the action id was real and the combo parsed. The result was
/// an override that the two halves of the app resolved differently: it is
/// unreachable in a content webview (the accelerator hook checks the fixed
/// block first) but was *also* unreachable in chrome (`buildTables` writes
/// the tab-jump entries over the remappable ones), so the action simply had
/// no key at all while Settings displayed one for it. Dropped on the way in
/// instead, so the stored map only ever contains combos that can fire.
pub fn is_reserved_combo(combo: &str) -> bool {
    matches!(combo, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9")
}

/// Virtual-key code for a recordable key name (a-z, 0-9, "tab", "=", "-") —
/// the same set `RECORDABLE_KEYS` in `src/lib/shortcuts.ts` allows the
/// remap recorder to pick from.
fn vk_for_key(key: &str) -> Option<u32> {
    if key.len() == 1 {
        let ch = key.chars().next()?;
        if ch.is_ascii_lowercase() {
            return Some(ch.to_ascii_uppercase() as u32);
        }
        if ch.is_ascii_digit() {
            return Some(VK_0 + (ch as u32 - '0' as u32));
        }
    }
    match key {
        "tab" => Some(VK_TAB),
        "=" => Some(VK_OEM_PLUS),
        "-" => Some(VK_OEM_MINUS),
        _ => None,
    }
}

/// Parses a combo string ("<key>" or "shift+<key>") into (shift, vk), or
/// `None` if the key isn't one `vk_for_key` recognizes.
pub fn parse_combo(combo: &str) -> Option<(bool, u32)> {
    let (shift, key) = match combo.strip_prefix("shift+") {
        Some(rest) => (true, rest),
        None => (false, combo),
    };
    Some((shift, vk_for_key(key)?))
}

/// Live (shift, vk) -> action-id map, rebuilt from `Settings.custom_shortcuts`
/// on every `update_settings` call (see `commands::settings::update_settings`)
/// and read fresh on every keypress by `install`'s handler below — so a
/// remap takes effect for already-open tabs immediately, no reload and no
/// separate live-listener plumbing needed.
#[derive(Default)]
pub struct ShortcutMap(pub RwLock<HashMap<(bool, u32), String>>);

/// Builds the effective (shift, vk) -> action-id map: every default, with
/// any valid override from `overrides` (action id -> combo string)
/// substituted in. An override with an unparseable combo or an unknown
/// action id is simply skipped — `Settings::apply_patch` already filters
/// those out before they reach here, but this stays defensive since nothing
/// stops a hand-edited `settings.json` from having either.
pub fn build(overrides: &HashMap<String, String>) -> HashMap<(bool, u32), String> {
    let mut map = HashMap::with_capacity(DEFAULT_SHORTCUTS.len());
    for (action, default_combo) in DEFAULT_SHORTCUTS {
        let combo = overrides
            .get(*action)
            .map(String::as_str)
            .unwrap_or(default_combo);
        let Some(key) = parse_combo(combo) else {
            continue;
        };
        map.insert(key, (*action).to_string());
    }
    map
}

fn is_key_down(vk: windows::Win32::UI::Input::KeyboardAndMouse::VIRTUAL_KEY) -> bool {
    (unsafe { GetKeyState(vk.0 as i32) } as u16 & 0x8000) != 0
}

/// Installs an accelerator-key hook on a tab's content webview controller
/// (called once per tab from `commands::tabs::create_tab`, alongside the
/// other native installs already done there) so browser-level shortcuts
/// work even while the page content has focus. The content webview is a
/// separate native OS surface from the chrome (React) webview, so a plain
/// `keydown` listener added to the chrome document never sees key events
/// that land on a page instead — this hook is what makes those shortcuts
/// work regardless of which webview currently has focus. Matches are
/// forwarded to chrome via a `browser-shortcut` event and marked `Handled`
/// so WebView2 doesn't also run its own default action for the same combo.
/// Turns off WebView2's own browser keys (F5/Ctrl+R reload, Ctrl+S save,
/// Ctrl+P print, Ctrl+U source, Ctrl+O open, F12…) in one of the browser's own
/// webviews: the chrome and the dropdown overlay.
///
/// In those, the keys acted on the browser's interface itself. F5 with the
/// address bar focused -- the reflex for "reload this page" -- reloaded the
/// whole chrome, which started over with a fresh tab while the tabs already
/// open carried on with no strip to show them. Text editing (copy, paste,
/// undo, select all) is not among these keys and keeps working; the chrome
/// handles reload and the rest itself (`useGlobalShortcuts`).
pub fn disable_browser_keys(webview: &tauri::Webview) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
    use windows::core::Interface;
    let _ = webview.with_webview(|platform_webview| unsafe {
        let Ok(core) = platform_webview.controller().CoreWebView2() else {
            return;
        };
        let Ok(settings) = core.Settings() else { return };
        if let Ok(settings3) = settings.cast::<ICoreWebView2Settings3>() {
            let _ = settings3.SetAreBrowserAcceleratorKeysEnabled(false);
        }
    });
}

pub fn install(controller: &ICoreWebView2Controller, app: AppHandle, tab_id: String) {
    let handler = AcceleratorKeyPressedEventHandler::create(Box::new(move |_sender, args| {
        let Some(args) = args else { return Ok(()) };

        let mut kind = COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN;
        let _ = unsafe { args.KeyEventKind(&mut kind) };
        if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
            && kind != COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN
        {
            return Ok(());
        }

        let mut vk = 0u32;
        let _ = unsafe { args.VirtualKey(&mut vk) };
        let shift = is_key_down(VK_SHIFT);
        let emit = |shortcut: &str| {
            crate::browser_window::emit_to_tab_window(&app, &tab_id, "browser-shortcut",
                serde_json::json!({ "shortcut": shortcut, "tabId": tab_id }),
            );
        };

        if is_key_down(VK_MENU) {
            // Alt+D: the address bar, as in every Windows browser.
            if vk == VK_D && !shift && !is_key_down(VK_CONTROL) {
                let _ = unsafe { args.SetHandled(true) };
                emit("focus-address-bar");
            }
            return Ok(());
        }

        // F6: the address bar too.
        if vk == VK_F6 && !shift && !is_key_down(VK_CONTROL) {
            let _ = unsafe { args.SetHandled(true) };
            emit("focus-address-bar");
            return Ok(());
        }

        // Esc stops a page that is still loading. Not taken from the page:
        // it is the key every dialog and menu on the web closes with, so the
        // page hears it as well, and the chrome only acts if there is a load
        // to stop.
        if vk == VK_ESCAPE && !shift && !is_key_down(VK_CONTROL) {
            emit("stop-loading");
            return Ok(());
        }
        // Shift+Esc: the task manager, as in Chrome.
        if vk == VK_ESCAPE && shift && !is_key_down(VK_CONTROL) {
            let _ = unsafe { args.SetHandled(true) };
            emit("task-manager");
            return Ok(());
        }

        // F5 (with or without Ctrl) is the browser's reload, not WebView2's:
        // WebView2's reloads whatever document is showing, and on the error
        // page that is the error page itself -- blank -- where the browser's
        // own reload goes back to the address that failed.
        // Ctrl+F5 and Shift+F5 reload past the cache.
        if vk == VK_F5 {
            let _ = unsafe { args.SetHandled(true) };
            emit(if is_key_down(VK_CONTROL) || shift { "hard-reload" } else { "reload" });
            return Ok(());
        }

        // F12, the developer tools, as in every Chromium browser.
        if vk == VK_F12 && !is_key_down(VK_CONTROL) && !shift {
            let _ = unsafe { args.SetHandled(true) };
            crate::browser_window::emit_to_tab_window(&app, &tab_id, "browser-shortcut",
                serde_json::json!({ "shortcut": "toggle-insight", "tabId": tab_id }),
            );
            return Ok(());
        }

        if !is_key_down(VK_CONTROL) {
            return Ok(());
        }

        let shortcut: Option<String> = match vk {
            VK_ADD => Some("zoom-in".into()),
            VK_SUBTRACT => Some("zoom-out".into()),
            VK_9 if !shift => Some("select-tab-last".into()),
            VK_1..=VK_8 if !shift => Some(format!("select-tab-{}", vk - VK_1 + 1)),
            _ => None,
        }
        .or_else(|| {
            app.state::<ShortcutMap>()
                .0
                .read()
                .get(&(shift, vk))
                .cloned()
        })
        // Ctrl+R, the other reload, unless the person has put something of
        // their own on it.
        .or_else(|| (vk == VK_R && !shift).then(|| "reload".to_string()))
        // Chrome's other two developer-tools keys: the Console, and picking
        // an element on the page.
        .or_else(|| (vk == VK_J && shift).then(|| "insight-console".to_string()))
        .or_else(|| (vk == VK_C && shift).then(|| "insight-inspect".to_string()));

        if let Some(shortcut) = shortcut {
            let _ = unsafe { args.SetHandled(true) };
            crate::browser_window::emit_to_tab_window(&app, &tab_id, "browser-shortcut",
                serde_json::json!({ "shortcut": shortcut, "tabId": tab_id }),
            );
        }

        Ok(())
    }));

    let mut token = 0i64;
    let _ = unsafe { controller.add_AcceleratorKeyPressed(&handler, &mut token) };
}
