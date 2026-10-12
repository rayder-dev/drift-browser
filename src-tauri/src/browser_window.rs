//! Browser windows: the first one, `"main"`, and any opened by dragging a
//! tab out of a strip (`"win-N"`).
//!
//! Every browser window is built the same way: an OS window whose label is
//! also the label of its chrome webview (tab strip, address bar), an
//! overlay webview for its menus and popups (see `overlay_label`), and the
//! content webviews of whichever tabs live in it. The tab-to-window record
//! is `BrowserState::tab_windows`; everything that used to mean "the main
//! window" now means "the window this tab, or this caller, belongs to".
//!
//! Events about a tab go to its own window's chrome (`emit_to_tab_window`).
//! The chrome listens only for events addressed to its own label (see
//! `src/lib/tauriEventFix.ts`), so a second window never hears about the
//! first window's tabs.

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Webview};

use crate::state::browser_state::BrowserState;

/// The window the browser starts with, and the one a link from another
/// program lands in when no other has been used.
pub const MAIN: &str = "main";

const SECONDARY_PREFIX: &str = "win-";

/// Whether `label` names a browser window (as opposed to a site app, a
/// popup, the Picture-in-Picture window, …).
pub fn is_browser_window(label: &str) -> bool {
    label == MAIN || label.starts_with(SECONDARY_PREFIX)
}

/// The overlay webview of `window` — its menus, suggestions and previews.
pub fn overlay_label(window: &str) -> String {
    if window == MAIN {
        "overlay".to_string()
    } else {
        format!("overlay-{window}")
    }
}

/// A fresh label for a new browser window.
pub fn next_label(app: &AppHandle) -> String {
    let mut n = 2;
    loop {
        let label = format!("{SECONDARY_PREFIX}{n}");
        if app.get_window(&label).is_none() {
            return label;
        }
        n += 1;
    }
}

/// The browser window a webview sits in — the chrome, an overlay or a tab.
pub fn of_webview(webview: &Webview) -> String {
    let label = webview.window().label().to_string();
    if is_browser_window(&label) {
        label
    } else {
        MAIN.to_string()
    }
}

/// The browser window `tab_id` lives in.
pub fn of_tab(app: &AppHandle, tab_id: &str) -> String {
    app.state::<BrowserState>().window_of(tab_id)
}

/// Sends `event` to the chrome of the window `tab_id` lives in.
pub fn emit_to_tab_window<S: Serialize + Clone>(
    app: &AppHandle,
    tab_id: &str,
    event: &str,
    payload: S,
) {
    let window = of_tab(app, tab_id);
    let _ = app.emit_to(window.as_str(), event, payload);
}

/// Sends `event` to `window`'s chrome and to its overlay — for the overlay
/// lifecycle, which both sides track.
pub fn emit_to_window_and_overlay<S: Serialize + Clone>(
    app: &AppHandle,
    window: &str,
    event: &str,
    payload: S,
) {
    let _ = app.emit_to(window, event, payload.clone());
    let _ = app.emit_to(overlay_label(window).as_str(), event, payload);
}

/// What every browser window does when it is resized or focused: keep its
/// tabs fitted to it, close its open menu (positioned against chrome that
/// has just moved), and remember it as the one in use.
pub fn install_layout_events(app: &AppHandle, window: &tauri::Window) {
    let app = app.clone();
    let label = window.label().to_string();
    window.on_window_event(move |event| match event {
        tauri::WindowEvent::Resized(_) => {
            let _ = crate::commands::tabs::reposition_window(&app, &label);
            // Hidden *and* announced: the triggers track their own open
            // state from `overlay-closed` (see `lib/overlayState.ts`), so
            // hiding the surface without saying so leaves every trigger
            // believing its panel is still up.
            if app.get_webview(&overlay_label(&label)).is_some() {
                log::info!("window {label}: resized, closing the open menu");
                crate::commands::tabs::hide_overlay_in(&app, &label);
            }
        }
        tauri::WindowEvent::Focused(focused) => {
            if *focused {
                *app.state::<BrowserState>().focused_window.lock() = Some(label.clone());
            }
            if crate::commands::tabs::is_page_fullscreen(&app, &label) {
                if let Some(window) = app.get_window(&label) {
                    crate::fullscreen::set_fullscreen_z_order_active(&window, *focused);
                }
            }
        }
        _ => {}
    });
}

/// The browser window most recently in use: where something arriving from
/// outside any window (a link from another program, a media key) goes.
pub fn focused(app: &AppHandle) -> String {
    app.state::<BrowserState>()
        .focused_window
        .lock()
        .clone()
        .filter(|label| app.get_window(label).is_some())
        .unwrap_or_else(|| MAIN.to_string())
}

/// Takes a secondary window down once it has no tabs left, with everything
/// kept about it. Its overlay and chrome are children of the OS window and
/// go with it. Never the first window: closing that one is closing the
/// browser, which has its own path through `lib.rs`.
pub fn close(app: &AppHandle, window: &str) {
    if window == MAIN {
        return;
    }
    forget(app, window);
    if let Some(handle) = app.get_window(window) {
        let _ = handle.destroy();
    }
}

/// Drops the per-window state of `window`.
pub fn forget(app: &AppHandle, window: &str) {
    let state = app.state::<BrowserState>();
    state.active_tabs.lock().remove(window);
    state.split_panes.lock().remove(window);
    state.reading_panel_open.lock().remove(window);
    state.insight_docks.lock().remove(window);
    {
        let mut focused = state.focused_window.lock();
        if focused.as_deref() == Some(window) {
            *focused = None;
        }
    }
    crate::commands::workspaces::forget_window(app, window);
    crate::commands::tab_groups::forget_window(app, window);
}

/// Every open browser window.
pub fn all(app: &AppHandle) -> Vec<String> {
    let mut labels: Vec<String> = app
        .windows()
        .into_keys()
        .filter(|label| is_browser_window(label))
        .collect();
    labels.sort();
    labels
}

/// Set once the first window is going away. Closing it ends the browser, and
/// the other windows are taken down with it — but as part of the browser
/// shutting down, not as windows the user closed, so their tabs stay in the
/// saved session (see `on_secondary_destroyed`).
static EXITING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// The first window is being destroyed: every other one goes with it.
pub fn close_all_for_exit(app: &AppHandle) {
    EXITING.store(true, std::sync::atomic::Ordering::SeqCst);
    for label in all(app) {
        if label != MAIN {
            if let Some(window) = app.get_window(&label) {
                let _ = window.destroy();
            }
        }
    }
}

/// A secondary window was closed by the user: its tabs are closed with it.
/// The webviews are already gone (children die with their window), so this
/// is the bookkeeping `close_tab` does for each.
fn on_secondary_destroyed(app: &AppHandle, label: &str) {
    INCOGNITO_WINDOWS.lock().remove(label);
    if EXITING.load(std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    let tabs = app.state::<BrowserState>().tabs_in(label);
    let app = app.clone();
    let label = label.to_string();
    tauri::async_runtime::spawn(async move {
        for tab in tabs {
            let _ = crate::commands::tabs::close_tab(app.clone(), tab.id, None).await;
        }
        forget(&app, &label);
    });
}

/// The page a window opened from a link starts on, until its chrome asks.
static START_URLS: std::sync::LazyLock<parking_lot::Mutex<std::collections::HashMap<String, String>>> =
    std::sync::LazyLock::new(Default::default);

/// Windows opened with Ctrl+Shift+N: every tab opened in one is private.
static INCOGNITO_WINDOWS: std::sync::LazyLock<parking_lot::Mutex<std::collections::HashSet<String>>> =
    std::sync::LazyLock::new(Default::default);

/// Whether new tabs in `window` open private by default.
pub fn is_incognito_window(window: &str) -> bool {
    INCOGNITO_WINDOWS.lock().contains(window)
}

/// Ctrl+N / Ctrl+Shift+N: a new browser window next to the calling one.
/// It starts like a window a tab was dragged into, minus the tab: its
/// chrome finds no tabs of its own and opens a fresh one, which in a
/// private window is private.
#[tauri::command]
pub async fn open_new_window(
    app: AppHandle,
    webview: Webview,
    incognito: bool,
    url: Option<String>,
) -> Result<(), String> {
    if incognito && !crate::webview2_runtime::supports_private_mode() {
        return Err(crate::webview2_runtime::PRIVATE_MODE_UNAVAILABLE.to_string());
    }
    let source = of_webview(&webview);
    let (position, size) = match app.get_window(&source) {
        Some(window) => {
            let scale = window.scale_factor().unwrap_or(1.0);
            let inner = window
                .inner_size()
                .map(|s| s.to_logical::<f64>(scale))
                .map(|s| (s.width, s.height))
                .unwrap_or((1200.0, 800.0));
            let size = if window.is_maximized().unwrap_or(false) {
                (inner.0 * 0.75, inner.1 * 0.75)
            } else {
                inner
            };
            let at = window
                .outer_position()
                .map(|p| p.to_logical::<f64>(scale))
                .map(|p| (p.x + 32.0, p.y + 32.0))
                .unwrap_or((80.0, 80.0));
            (at, size)
        }
        None => ((80.0, 80.0), (1200.0, 800.0)),
    };
    let label = next_label(&app);
    if incognito {
        INCOGNITO_WINDOWS.lock().insert(label.clone());
    }
    // A link opened "in a new window": the window's first tab is that page
    // rather than a new-tab page — handed to its chrome on start.
    if let Some(url) = url.filter(|u| u.starts_with("http://") || u.starts_with("https://")) {
        START_URLS.lock().insert(label.clone(), url);
    }
    if let Err(e) = open_window(&app, &label, position, size) {
        INCOGNITO_WINDOWS.lock().remove(&label);
        return Err(e);
    }
    Ok(())
}

/// Builds a new, empty browser window: an undecorated OS window like the
/// first one, its chrome webview, and its overlay. Its tabs are handed to it
/// by the caller.
fn open_window(
    app: &AppHandle,
    label: &str,
    position: (f64, f64),
    size: (f64, f64),
) -> Result<tauri::Window, String> {
    use tauri::{LogicalPosition, LogicalSize, WebviewBuilder, WebviewUrl};

    let window = tauri::window::WindowBuilder::new(app, label)
        .title("Drift")
        .inner_size(size.0, size.1)
        .min_inner_size(400.0, 300.0)
        .position(position.0, position.1)
        .decorations(false)
        .transparent(true)
        .shadow(true)
        .visible(true)
        .build()
        .map_err(|e| format!("could not open a window: {e}"))?;

    #[cfg(windows)]
    crate::set_large_window_icon(&window);
    crate::alt_menu::install(&window);
    crate::genie::install(&window, app);
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::Graphics::Dwm::{
            DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND,
        };
        if let Ok(hwnd) = window.hwnd() {
            let preference = DWMWCP_DONOTROUND;
            unsafe {
                let _ = DwmSetWindowAttribute(
                    HWND(hwnd.0),
                    DWMWA_WINDOW_CORNER_PREFERENCE,
                    &preference as *const _ as *const std::ffi::c_void,
                    std::mem::size_of_val(&preference) as u32,
                );
            }
        }
    }

    // The chrome: the same page as the first window's, told by its own label
    // (see `src/lib/windowLabel.ts`) that it starts from the tabs handed to
    // it rather than from the saved session.
    let mut chrome_builder = WebviewBuilder::new(label, WebviewUrl::App("index.html".into()))
        .additional_browser_args(crate::state::browser_state::session_browser_args());
    // The profile's folder, like every tab: one set of engine processes.
    if let Some(dir) = app.try_state::<crate::profiles::storage::ProfileWebviewDir>() {
        chrome_builder = chrome_builder.data_directory(dir.0.clone());
    }
    let chrome = window
        .add_child(
            chrome_builder
                .transparent(true)
                .auto_resize(),
            LogicalPosition::new(0.0, 0.0),
            LogicalSize::new(size.0, size.1),
        )
        .map_err(|e| format!("could not build the window's chrome: {e}"))?;
    #[cfg(windows)]
    crate::shortcuts::disable_browser_keys(&chrome);
    #[cfg(windows)]
    crate::chrome_drop::install(&chrome);
    #[cfg(not(windows))]
    let _ = chrome;

    install_layout_events(app, &window);
    let app_for_destroy = app.clone();
    let label_for_destroy = label.to_string();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            on_secondary_destroyed(&app_for_destroy, &label_for_destroy);
        }
    });

    crate::commands::tabs::ensure_overlay_webview(app, label)?;
    *app.state::<BrowserState>().focused_window.lock() = Some(label.to_string());
    Ok(window)
}

/// What a browser window's chrome starts from: its tabs and the one in front.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowTabs {
    tabs: Vec<crate::state::tab_state::TabInfo>,
    active: Option<String>,
    /// For a window opened from a link: the address its first tab opens.
    start_url: Option<String>,
}

/// The tabs of the calling window. A window opened by dragging a tab out
/// asks this on start instead of restoring the session.
#[tauri::command]
pub fn list_window_tabs(app: AppHandle, webview: Webview) -> WindowTabs {
    let window = of_webview(&webview);
    let state = app.state::<BrowserState>();
    WindowTabs {
        tabs: state.tabs_in(&window),
        active: state.active_in(&window),
        start_url: START_URLS.lock().remove(&window),
    }
}

/// Moves tab `id` out of its window into a new one, placed with its top-left
/// corner near (`x`, `y`) in screen coordinates — where the tab was dropped.
///
/// The page itself is moved, not reloaded: its webview is re-parented into
/// the new window, so a video keeps playing and a half-filled form stays
/// filled. A tab alone in its window has nowhere to be dragged out of, and is
/// left where it is.
#[tauri::command]
pub async fn detach_tab(app: AppHandle, id: String, x: f64, y: f64) -> Result<(), String> {
    use crate::state::tab_state::tab_webview_label;

    let (source, source_tabs) = {
        let state = app.state::<BrowserState>();
        let source = state.window_of(&id);
        let tabs = state.tabs_in(&source);
        (source, tabs)
    };
    let Some(position) = source_tabs.iter().position(|t| t.id == id) else {
        return Err("tab not found".to_string());
    };
    if source_tabs.len() < 2 {
        return Ok(());
    }

    // Out of fullscreen and split view first: both are about the window it
    // is leaving.
    if app.state::<BrowserState>().fullscreen_tab_id.lock().as_deref() == Some(id.as_str()) {
        crate::fullscreen::release_window(&app);
    }
    {
        let state = app.state::<BrowserState>();
        let mut panes = state.split_panes.lock();
        if panes
            .get(&source)
            .is_some_and(|p| p.iter().any(|pane| pane.tab_id == id))
        {
            panes.remove(&source);
        }
    }

    let source_window = app
        .get_window(&source)
        .ok_or_else(|| format!("window {source} not found"))?;
    let scale = source_window.scale_factor().map_err(|e| e.to_string())?;
    let size = source_window
        .inner_size()
        .map_err(|e| e.to_string())?
        .to_logical::<f64>(scale);
    // A maximised window's size would make a new window that covers the
    // whole screen; the new one is a little smaller than the old instead.
    let size = if source_window.is_maximized().unwrap_or(false) {
        (size.width * 0.75, size.height * 0.75)
    } else {
        (size.width, size.height)
    };
    // Dropped coordinates arrive in physical pixels; the window is placed in
    // logical ones, a little up and left so the pointer lands on its strip.
    let at = ((x / scale - 80.0).max(0.0), (y / scale - 16.0).max(0.0));

    let label = next_label(&app);
    // A tab pulled out of a private window stays in a private one, or the
    // next tab opened beside it would come up as an ordinary tab.
    if is_incognito_window(&source) {
        INCOGNITO_WINDOWS.lock().insert(label.clone());
    }
    let window = match open_window(&app, &label, at, size) {
        Ok(window) => window,
        Err(e) => {
            INCOGNITO_WINDOWS.lock().remove(&label);
            return Err(e);
        }
    };

    let was_active = app.state::<BrowserState>().active_in(&source).as_deref() == Some(id.as_str());
    {
        let state = app.state::<BrowserState>();
        state.tab_windows.lock().insert(id.clone(), label.clone());
        state.set_active_in(&label, Some(id.clone()));
    }
    if let Some(webview) = app.get_webview(&tab_webview_label(&id)) {
        if let Err(e) = webview.reparent(&window) {
            // The page never left its window, so the bookkeeping goes back
            // too, and the empty window opened for it is taken down. Left as
            // it was, the tab was recorded in a window that holds nothing.
            app.state::<BrowserState>()
                .tab_windows
                .lock()
                .insert(id.clone(), source.clone());
            close(&app, &label);
            return Err(format!("could not move the tab: {e}"));
        }
        crate::commands::tabs::place_tab_now(&app, &id);
        let _ = webview.show();
        crate::commands::tabs::raise_webview(&webview);
    } else if app.state::<BrowserState>().suspended.lock().contains(&id) {
        // A suspended tab has no page to move; the new window wakes it.
        let _ = crate::commands::tabs::switch_tab(app.clone(), id.clone()).await;
    }

    // The window it left shows its neighbour, as if the tab had closed.
    let next = if was_active {
        let remaining: Vec<_> = source_tabs.into_iter().filter(|t| t.id != id).collect();
        remaining
            .get(position)
            .or_else(|| remaining.get(position.saturating_sub(1)))
            .map(|t| t.id.clone())
    } else {
        None
    };
    if was_active {
        app.state::<BrowserState>().set_active_in(&source, None);
    }
    if let Some(next) = &next {
        let _ = crate::commands::tabs::switch_tab(app.clone(), next.clone()).await;
    }
    let _ = app.emit_to(
        source.as_str(),
        "tab-detached",
        serde_json::json!({ "id": id, "next": next }),
    );

    // Still holding the button: the new window follows the pointer until it
    // is let go, the way a tab pulled out of any browser does. Asked of the
    // button itself rather than assumed — handed a move with nothing held,
    // the system would wait for a click that is not coming.
    #[cfg(windows)]
    {
        use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
        let held = (unsafe { GetAsyncKeyState(VK_LBUTTON.0 as i32) } as u16) & 0x8000 != 0;
        if held {
            let _ = window.start_dragging();
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overlay_labels() {
        assert_eq!(overlay_label(MAIN), "overlay");
        assert_eq!(overlay_label("win-3"), "overlay-win-3");
    }

    #[test]
    fn only_browser_windows_count() {
        assert!(is_browser_window("main"));
        assert!(is_browser_window("win-2"));
        assert!(!is_browser_window("site-app-1"));
        assert!(!is_browser_window("pip-a-1"));
        assert!(!is_browser_window("popup-0"));
    }
}
