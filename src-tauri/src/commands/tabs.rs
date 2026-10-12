use std::path::PathBuf;
use std::sync::Arc;

use serde_json::json;

/// The class and id tokens a page reports, for generic cosmetic filtering —
/// see `adblock::cosmetic::COLLECT_TOKENS_SCRIPT`.
#[derive(serde::Deserialize)]
struct PageTokens {
    classes: Vec<String>,
    ids: Vec<String>,
}
use tauri::{
    webview::{NewWindowResponse, PageLoadEvent},
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, WebviewBuilder, WebviewUrl,
};

use crate::adblock::engine::AdblockEngine;
use crate::history::storage::HistoryState;
use crate::settings::storage::SettingsState;
use crate::state::browser_state::{layout_metrics, BrowserState};
use crate::state::tab_state::{tab_webview_label, TabActivity, TabInfo};

/// Sentinel URL used for the New Tab Page. Never dereferenced as a real URL;
/// only used for chrome-side display (address bar shows it as empty).
pub const NEW_TAB_URL: &str = "browser://newtab";

/// Sentinel URL used for the History page — same trick as `NEW_TAB_URL`.
pub const HISTORY_URL: &str = "browser://history";

/// Sentinel URL used for the Bookmarks page — same trick as `NEW_TAB_URL`.
pub const BOOKMARKS_URL: &str = "browser://bookmarks";

/// Sentinel URL used for the Downloads page — same trick as `NEW_TAB_URL`.
pub const DOWNLOADS_URL: &str = "browser://downloads";

/// Sentinel URL used for the Plugins manager page — same trick as `NEW_TAB_URL`.
pub const PLUGINS_URL: &str = "browser://plugins";

/// Sentinel URL used for the tracker-blocking dashboard — same trick as `NEW_TAB_URL`.
pub const ADBLOCK_STATS_URL: &str = "browser://adblock-stats";

/// Sentinel URL used for the screenshot editor page — same trick as `NEW_TAB_URL`.
pub const SCREENSHOT_URL: &str = "browser://screenshot";

/// Sentinel URL used for the Site Permissions overview page — same trick as `NEW_TAB_URL`.
pub const PERMISSIONS_URL: &str = "browser://permissions";

/// Sentinel URL used for the Saved Articles page — same trick as `NEW_TAB_URL`.
pub const SAVED_ARTICLES_URL: &str = "browser://saved-articles";


/// Sentinel URL used for the Settings page — same trick as `NEW_TAB_URL`.
pub const SETTINGS_URL: &str = "browser://settings";

/// Sentinel URL used for the hidden New Tab shortcuts page — same trick as
/// `NEW_TAB_URL`. Opened from the New Tab page's own "Hidden" button, which
/// is the only way in: it exists to hold what was taken off that grid.
pub const HIDDEN_URL: &str = "browser://hidden";

/// Upper bound on how long `suspend_tab_impl` waits for a tab to hand back
/// its scroll/form state before suspending without it. Generous on purpose:
/// the wait normally ends the moment the page answers, so this only ever
/// costs anything for a page that is never going to, and the previous
/// too-short fixed delay is exactly what made suspension lose user data.
const SNAPSHOT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);

/// Minimum time a webview is kept alive after `capture_tab_thumbnail` so
/// WebView2's fire-and-forget `CapturePreview` can finish. Independent of
/// `SNAPSHOT_TIMEOUT`: the thumbnail is cosmetic and shouldn't hold a
/// suspend open, but cutting it off entirely leaves suspended tabs showing
/// a stale preview.
const THUMBNAIL_SETTLE: std::time::Duration = std::time::Duration::from_millis(200);

/// Runs a best-effort webview operation, reporting a failure instead of
/// discarding it.
///
/// The geometry and visibility calls below are genuinely best-effort — none
/// of them has a caller that could do anything useful with an error, and
/// failing a whole command because one tab could not be repositioned would
/// be worse than the glitch itself. But discarding the result outright, as
/// these all used to, meant a mispositioned or stuck-hidden webview left no
/// trace anywhere: exactly the class of "silent UI glitch with nothing to
/// go on" that is impossible to diagnose from a user's bug report.
///
/// `context` should name the tab and the operation, e.g. `"show tab 3"`.
fn best_effort<T, E: std::fmt::Display>(context: &str, result: Result<T, E>) {
    if let Err(e) = result {
        log::warn!("{context}: {e}");
    }
}

fn hostname_or_url(url: &str) -> String {
    Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_else(|| url.to_string())
}

/// Hosts this browser's own bundled pages can legitimately load from:
/// `tauri.localhost` in a Windows/Android release build, plain `localhost`
/// (`tauri://localhost` on macOS/Linux, and Vite's dev server) — see
/// `tauri`'s `tauri_protocol_url`.
const INTERNAL_PAGE_HOSTS: &[&str] = &["tauri.localhost", "localhost", "127.0.0.1"];

/// True if `url` is this browser's own `asset` page (`asset` being an
/// absolute path like `/newtab.html`).
///
/// Both halves matter. These predicates decide that a tab is showing an
/// internal page, and everything downstream follows from that: the address
/// bar is blanked to a `browser://` sentinel, the title is replaced with a
/// fixed one, and the visit is kept out of history. The old test was
/// `url.contains("/newtab.html")` — substring, no origin check — so any web
/// page reachable at that path (`https://evil.test/newtab.html`) took over
/// the New Tab page's identity: the address bar showed an empty New Tab
/// while an attacker's document was live in the tab, and the visit left no
/// trace in history. Matching on the parsed path (not a substring, so a
/// query string or a deeper path can't smuggle it in) *and* on the app's own
/// host closes both halves of that.
fn is_internal_page(url: &str, asset: &str) -> bool {
    let Ok(parsed) = Url::parse(url) else {
        return false;
    };
    parsed
        .host_str()
        .is_some_and(|host| INTERNAL_PAGE_HOSTS.contains(&host.to_ascii_lowercase().as_str()))
        && parsed.path() == asset
}

/// True for the internal New Tab Page asset, in both dev (Vite serves it at
/// `/newtab.html`) and production builds. Incognito tabs load
/// `newtab.html?incognito=1` (see `create_tab`) to tell the page which icon
/// to show — the query string is not part of the path, so it still matches.
fn is_new_tab_url(url: &str) -> bool {
    is_internal_page(url, "/newtab.html")
}

/// True for the internal History page asset — see `is_new_tab_url`.
fn is_history_url(url: &str) -> bool {
    is_internal_page(url, "/history.html")
}

/// True for the internal Bookmarks page asset — see `is_new_tab_url`.
fn is_bookmarks_url(url: &str) -> bool {
    is_internal_page(url, "/bookmarks.html")
}

/// True for the internal Downloads page asset — see `is_new_tab_url`.
fn is_downloads_url(url: &str) -> bool {
    is_internal_page(url, "/downloads.html")
}

/// True for the internal Plugins manager page asset — see `is_new_tab_url`.
/// Deliberately excludes `?bg=` URLs (a plugin's *background* webview also
/// loads `plugins.html`, just with a query string picking a different
/// sub-view — see `commands::plugins::spawn_plugin_background`) so a
/// background webview never gets mistaken for a user-visible tab.
fn is_plugins_url(url: &str) -> bool {
    is_internal_page(url, "/plugins.html")
        && !Url::parse(url)
            .ok()
            .and_then(|u| u.query().map(|q| q.contains("bg=")))
            .unwrap_or(false)
}

/// True for the internal tracker-dashboard page asset — see `is_new_tab_url`.
fn is_adblock_stats_url(url: &str) -> bool {
    is_internal_page(url, "/adblock-stats.html")
}

/// True for the internal screenshot editor page asset — see `is_new_tab_url`.
fn is_screenshot_url(url: &str) -> bool {
    is_internal_page(url, "/screenshot.html")
}

/// True for the internal Site Permissions overview page asset — see `is_new_tab_url`.
fn is_permissions_url(url: &str) -> bool {
    is_internal_page(url, "/permissions.html")
}

/// True for the internal Saved Articles page asset — see `is_new_tab_url`.
fn is_saved_articles_url(url: &str) -> bool {
    is_internal_page(url, "/saved-articles.html")
}

/// Sentinel prefix for a plugin's own page: `browser://plugin/<id>`. The page
/// itself is the `plugin-page.html` shell with `?id=<id>`; see
/// `plugins::page` for why the plugin's code runs in a sandboxed frame inside
/// it.
pub const PLUGIN_PAGE_PREFIX: &str = "browser://plugin/";

/// The plugin id in `browser://plugin/<id>`, if it is a usable one.
fn plugin_id_of_sentinel(url: &str) -> Option<&str> {
    let id = url.strip_prefix(PLUGIN_PAGE_PREFIX)?;
    crate::plugins::manifest::is_valid_id(id).then_some(id)
}

/// The plugin id of a `plugin-page.html?id=<id>` document on the app's own
/// host. Like every internal page predicate: parsed path and host, never a
/// substring.
fn plugin_id_of_page_url(url: &str) -> Option<String> {
    if !is_internal_page(url, "/plugin-page.html") {
        return None;
    }
    let parsed = Url::parse(url).ok()?;
    let id = parsed
        .query_pairs()
        .find(|(key, _)| key == "id")
        .map(|(_, value)| value.into_owned())?;
    crate::plugins::manifest::is_valid_id(&id).then_some(id)
}

/// A `browser://plugin/<id>` address stays one only while that plugin is
/// enabled, holds `ui` and declares a page; otherwise it is the New Tab page,
/// the same answer an unknown `browser://` address gets.
fn usable_plugin_page(app: &AppHandle, url: String) -> String {
    let Some(id) = plugin_id_of_sentinel(&url) else {
        return url;
    };
    let plugins = app.state::<crate::plugins::storage::PluginsState>();
    let usable = plugins.has_permission(id, crate::plugins::manifest::PluginPermission::Ui)
        && plugins
            .get(id)
            .and_then(|p| p.manifest.ui)
            .is_some_and(|ui| ui.page.is_some());
    if usable {
        url
    } else {
        log::info!("no usable plugin page {url}; opening the New Tab page instead");
        NEW_TAB_URL.to_string()
    }
}

/// `internal_page_identity`, plus plugin pages: their sentinel carries the
/// plugin's id and their title is the plugin's name.
fn page_identity(app: &AppHandle, url: &str) -> Option<(String, String)> {
    if let Some((sentinel, title)) = internal_page_identity(url) {
        return Some((sentinel.to_string(), title.to_string()));
    }
    let id = plugin_id_of_page_url(url)?;
    let name = app
        .state::<crate::plugins::storage::PluginsState>()
        .get(&id)
        .map(|p| p.manifest.name)
        .unwrap_or_else(|| "Plugin".to_string());
    Some((format!("{PLUGIN_PAGE_PREFIX}{id}"), name))
}

/// True for the internal Settings page asset — see `is_new_tab_url`.
fn is_settings_url(url: &str) -> bool {
    is_internal_page(url, "/settings.html")
}

/// True for the internal hidden page asset — see `is_new_tab_url`.
fn is_hidden_url(url: &str) -> bool {
    is_internal_page(url, "/hidden.html")
}

/// The `browser://` sentinel and fixed title for one of this browser's own
/// bundled pages, or `None` for ordinary web content.
///
/// Every path that learns a tab's URL has to go through this, not just the
/// full-load one. Only `PageLoadEvent::Finished` used to map these back, so
/// the moment an internal page changed its own location without a real
/// navigation — clicking a section in Settings is a hash change, and hash
/// changes never fire a page load — the address bar fell back to the raw
/// asset URL (`http://tauri.localhost/settings.html#search`, complete with
/// the "not secure" warning that `http:` earns), and the same events filed
/// that asset URL in history.
fn internal_page_identity(url: &str) -> Option<(&'static str, &'static str)> {
    if is_new_tab_url(url) {
        Some((NEW_TAB_URL, "New Tab"))
    } else if is_history_url(url) {
        Some((HISTORY_URL, "History"))
    } else if is_bookmarks_url(url) {
        Some((BOOKMARKS_URL, "Bookmarks"))
    } else if is_downloads_url(url) {
        Some((DOWNLOADS_URL, "Downloads"))
    } else if is_plugins_url(url) {
        Some((PLUGINS_URL, "Extensions"))
    } else if is_adblock_stats_url(url) {
        Some((ADBLOCK_STATS_URL, "Tracker Activity"))
    } else if is_screenshot_url(url) {
        Some((SCREENSHOT_URL, "Screenshot"))
    } else if is_permissions_url(url) {
        Some((PERMISSIONS_URL, "Site Permissions"))
    } else if is_saved_articles_url(url) {
        Some((SAVED_ARTICLES_URL, "Saved Articles"))
    } else if is_settings_url(url) {
        Some((SETTINGS_URL, "Settings"))
    } else if is_hidden_url(url) {
        Some((HIDDEN_URL, "Hidden bookmarks"))
    } else {
        None
    }
}

/// True for the empty document that backs a `NavigateToString` page — which
/// in this app means Drift's own network-error page (see `error_page`).
fn is_blank_url(url: &str) -> bool {
    url.is_empty() || url.starts_with("about:blank")
}

/// True while a tab's page in `window` is in fullscreen and owns that
/// whole window.
pub(crate) fn is_page_fullscreen(app: &AppHandle, window: &str) -> bool {
    let state = app.state::<BrowserState>();
    let held = state.fullscreen_tab_id.lock().clone();
    held.is_some_and(|id| state.window_of(&id) == window)
}

/// The content area's top and left edges in `window`: below the chrome, and
/// right of the vertical tab list and of an Insight panel docked left.
pub(crate) fn current_metrics(app: &AppHandle, window: &str) -> (f64, f64) {
    if is_page_fullscreen(app, window) {
        return (0.0, 0.0);
    }
    let (chrome_height, sidebar_inset) = {
        let settings_state = app.state::<SettingsState>();
        let settings = settings_state.settings.lock();
        layout_metrics(&settings)
    };
    let left_dock = insight_dock_on(app, window, crate::state::browser_state::DockSide::Left);
    (chrome_height, sidebar_inset + left_dock)
}

/// How much of the content area an Insight panel docked to `side` of
/// `window` takes, or 0 when it is closed or docked elsewhere.
fn insight_dock_on(app: &AppHandle, window: &str, side: crate::state::browser_state::DockSide) -> f64 {
    app.state::<BrowserState>()
        .insight_docks
        .lock()
        .get(window)
        .filter(|dock| dock.side == side)
        .map_or(0.0, |dock| dock.size)
}

pub(crate) fn content_size(app: &AppHandle, label: &str) -> Result<(f64, f64), String> {
    let window = app
        .get_window(label)
        .ok_or_else(|| format!("window {label} not found"))?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let size = window
        .inner_size()
        .map_err(|e| e.to_string())?
        .to_logical::<f64>(scale);
    let (chrome_height, sidebar_inset) = current_metrics(app, label);
    let state = app.state::<BrowserState>();
    let fullscreen = is_page_fullscreen(app, label);
    let reading_inset = if !fullscreen && state.reading_panel_open.lock().contains(label) {
        crate::state::browser_state::READING_PANEL_WIDTH
    } else {
        0.0
    };
    // A panel docked left is already in `sidebar_inset` (see
    // `current_metrics`); right and bottom come off the far edges here.
    let (insight_right, insight_bottom) = if fullscreen {
        (0.0, 0.0)
    } else {
        use crate::state::browser_state::DockSide;
        (
            insight_dock_on(app, label, DockSide::Right),
            insight_dock_on(app, label, DockSide::Bottom),
        )
    };
    Ok((
        (size.width - sidebar_inset - reading_inset - insight_right).max(0.0),
        (size.height - chrome_height - insight_bottom).max(0.0),
    ))
}

/// Repositions/resizes every open tab's content webview to match the current
/// window size and layout metrics (chrome height + sidebar inset). Shared by
/// the window resize handler (`lib.rs`) and by settings updates that change
/// the layout (tab layout mode, sidebar width) — both need the exact same
/// "make every webview match this rectangle" logic, previously duplicated.
///
/// If split view is active (`BrowserState::split_panes` non-empty), each
/// assigned tab is instead resized to its fractional pane rect scaled to the
/// current window size — the panes are stored as fractions specifically so a
/// resize can recompute them here without the frontend having to resend
/// anything. Tabs not currently assigned to a pane are left alone; they're
/// hidden already (see `set_split_panes`) so their position doesn't matter.
pub fn reposition_all_tabs(app: &AppHandle) -> Result<(), String> {
    let mut result = Ok(());
    for window in crate::browser_window::all(app) {
        if let Err(e) = reposition_window(app, &window) {
            result = Err(e);
        }
    }
    result
}

/// `reposition_all_tabs` for one browser window.
pub fn reposition_window(app: &AppHandle, label: &str) -> Result<(), String> {
    if let Some(window) = app.get_window(label) {
        if window.is_minimized().unwrap_or(false) {
            return Ok(());
        }
    }

    let (width, height) = content_size(app, label)?;
    let (chrome_height, sidebar_inset) = current_metrics(app, label);
    let state = app.state::<BrowserState>();

    let fullscreen_id = state
        .fullscreen_tab_id
        .lock()
        .clone()
        .filter(|id| state.window_of(id) == label);
    if let Some(fullscreen_id) = fullscreen_id {
        place_tab_in_content_area(
            app,
            &fullscreen_id,
            width,
            height,
            chrome_height,
            sidebar_inset,
        );
        return Ok(());
    }

    let panes = state.panes_in(label);
    if !panes.is_empty() {
        for pane in &panes {
            if let Some(webview) = app.get_webview(&tab_webview_label(&pane.tab_id)) {
                let left = sidebar_inset + pane.left_frac * width;
                let top = chrome_height + pane.top_frac * height;
                let w = pane.width_frac * width;
                let h = pane.height_frac * height;
                best_effort(
                    &format!("position split pane for tab {}", pane.tab_id),
                    webview.set_position(LogicalPosition::new(left, top)),
                );
                best_effort(
                    &format!("size split pane for tab {}", pane.tab_id),
                    webview.set_size(LogicalSize::new(w, h)),
                );
            }
        }
        return Ok(());
    }

    if let Some(active_id) = state.active_in(label) {
        place_tab_in_content_area(app, &active_id, width, height, chrome_height, sidebar_inset);
    }
    Ok(())
}

/// Places one tab's webview over the full content area.
///
/// Called both by `reposition_all_tabs` (for the currently visible tab) and
/// by every path that makes a previously hidden tab visible — `switch_tab`
/// and `set_webview_visible` — because a tab hidden across a window resize
/// still carries the geometry it had when it was hidden.
pub(crate) fn place_tab_in_content_area(
    app: &AppHandle,
    id: &str,
    width: f64,
    height: f64,
    chrome_height: f64,
    sidebar_inset: f64,
) {
    if let Some(webview) = app.get_webview(&tab_webview_label(id)) {
        best_effort(
            &format!("position tab {id}"),
            webview.set_position(LogicalPosition::new(sidebar_inset, chrome_height)),
        );
        best_effort(
            &format!("size tab {id}"),
            webview.set_size(LogicalSize::new(width, height)),
        );
    }
}

/// Raises a webview to the top of the window's child z-order.
///
/// Tab content webviews are sibling child windows, and nothing about being
/// resized changes their stacking. A tab that grows to cover the whole
/// window (page-triggered fullscreen) can therefore still be painted over by
/// another sibling that happens to sit above it — which is exactly what made
/// a fullscreen video in a split pane appear *behind* the other panes.
/// Same mechanism `show_overlay` already uses to keep the overlay on top.
#[cfg(windows)]
pub(crate) fn raise_webview(webview: &tauri::Webview) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_TOP, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    };
    let _ = webview.with_webview(|platform_webview| unsafe {
        let mut hwnd = HWND::default();
        if platform_webview
            .controller()
            .ParentWindow(&mut hwnd)
            .is_ok()
        {
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOP),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    });
}

#[cfg(not(windows))]
pub(crate) fn raise_webview(_webview: &tauri::Webview) {}

/// Raises a tab's webview, then its window's overlay back over it.
///
/// The overlay (every dropdown and menu) is raised only when it opens, so a
/// tab raised while one is open — a bookmark folder's links opened into
/// background tabs with the folder still showing, say — would otherwise be
/// stacked on top of the very menu being used. Raising a hidden overlay
/// shows nothing.
fn raise_tab(app: &AppHandle, tab_id: &str) {
    let Some(webview) = app.get_webview(&tab_webview_label(tab_id)) else {
        return;
    };
    raise_webview(&webview);
    let window = app.state::<BrowserState>().window_of(tab_id);
    if let Some(overlay) = app.get_webview(&crate::browser_window::overlay_label(&window)) {
        raise_webview(&overlay);
    }
}

/// The content rect of the split pane `id` currently occupies, in logical
/// window coordinates, or `None` if that tab isn't in a pane (or split view
/// isn't active).
pub(crate) fn pane_rect_for_tab(app: &AppHandle, id: &str) -> Option<(f64, f64, f64, f64)> {
    let state = app.state::<BrowserState>();
    let window = state.split_window_of(id)?;
    let pane = state
        .panes_in(&window)
        .into_iter()
        .find(|p| p.tab_id == id)?;
    let (width, height) = content_size(app, &window).ok()?;
    let (chrome_height, sidebar_inset) = current_metrics(app, &window);
    Some((
        sidebar_inset + pane.left_frac * width,
        chrome_height + pane.top_frac * height,
        pane.width_frac * width,
        pane.height_frac * height,
    ))
}

// --- Never an empty content area -------------------------------------------
//
// The window and the chrome are transparent (rounded corners), and the tab
// webviews are the only thing painting the content area. So any moment with
// no tab showing there shows whatever is *behind the window* — the desktop,
// another app — and that was the flicker on every tab change: the tab being
// left was hidden (or closed) first and the next one shown after, a fresh
// webview is transparent until its first paint, and a webview that has been
// hidden comes back blank for a frame or two before it repaints.
//
// So the tab being left stays up until the one replacing it has painted —
// what Chrome calls paint holding — and only then goes.

/// How long the tab being left stays behind one that was already built: a
/// couple of frames, for a webview coming back from hidden to repaint.
const REPAINT_SETTLE: std::time::Duration = std::time::Duration::from_millis(60);

/// How long a freshly built tab waits, once its page says it is ready, for
/// that page's first frame to reach the screen before it is raised.
const FIRST_FRAME_SETTLE: std::time::Duration = std::time::Duration::from_millis(24);

/// Most a freshly built tab's first page may hold the previous one on screen
/// before it goes anyway — a slow site is better shown loading than not at
/// all.
const FIRST_PAINT_MAX: std::time::Duration = std::time::Duration::from_millis(1000);

/// Tab id -> signalled when that tab's first page has loaded.
static FIRST_LOADS: std::sync::LazyLock<
    parking_lot::Mutex<std::collections::HashMap<String, Arc<tokio::sync::Notify>>>,
> = std::sync::LazyLock::new(Default::default);

/// Starts waiting for `id`'s next page load; call before building its webview.
fn expect_first_load(id: &str) -> Arc<tokio::sync::Notify> {
    let notify = Arc::new(tokio::sync::Notify::new());
    FIRST_LOADS.lock().insert(id.to_string(), notify.clone());
    notify
}

/// Called from the tab's page-load handler.
fn first_load_done(id: &str) {
    if let Some(notify) = FIRST_LOADS.lock().remove(id) {
        // Stores a permit when nobody is waiting yet, so a load that beats
        // the waiter is not lost.
        notify.notify_one();
    }
}

/// Hides `outgoing` once whatever replaced it in `window` has had time to
/// paint: after `first_load` fires (or `FIRST_PAINT_MAX`), plus a couple of
/// frames.
///
/// Checked again at the end rather than trusted from the start: by then the
/// person may have switched back to `outgoing`, or opened split view, and
/// hiding it would empty the screen this exists to keep full.
///
/// With `first_load`, `incoming` is a freshly built webview, which comes into
/// existence on top of everything — dark and empty until it paints — so the
/// caller puts `outgoing` back above it, and it is raised here once its page
/// says it is ready (see `page_is_ready`).
///
/// The receiver answers once `incoming` has been raised over `outgoing` (at
/// once when there was nothing to wait for), for a caller that wants to tell
/// the chrome about the new tab at the very moment its page appears.
fn hide_once_covered(
    app: &AppHandle,
    window: String,
    outgoing: String,
    incoming: String,
    first_load: Option<Arc<tokio::sync::Notify>>,
) -> tokio::sync::oneshot::Receiver<()> {
    let (raised_tx, raised_rx) = tokio::sync::oneshot::channel::<()>();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut raised_tx = Some(raised_tx);
        if first_load.is_none() {
            if let Some(tx) = raised_tx.take() {
                let _ = tx.send(());
            }
        }
        if let Some(notify) = first_load {
            let deadline = tokio::time::Instant::now() + FIRST_PAINT_MAX;
            if tokio::time::timeout_at(deadline, notify.notified())
                .await
                .is_err()
            {
                let mut waiting = FIRST_LOADS.lock();
                if waiting.get(&incoming).is_some_and(|n| Arc::ptr_eq(n, &notify)) {
                    waiting.remove(&incoming);
                }
            }
            while tokio::time::Instant::now() < deadline && !page_is_ready(&app, &incoming).await {
                tokio::time::sleep(std::time::Duration::from_millis(16)).await;
            }
            let still_in_front = app
                .state::<BrowserState>()
                .active_in(&window)
                .as_deref()
                == Some(incoming.as_str());
            if still_in_front {
                // A page that has finished loading has not necessarily put
                // its first frame on screen: raised that instant, the new
                // tab showed the webview's own white for a moment before the
                // page arrived. A couple of frames covers it.
                tokio::time::sleep(FIRST_FRAME_SETTLE).await;
                raise_tab(&app, &incoming);
            }
            if let Some(tx) = raised_tx.take() {
                let _ = tx.send(());
            }
        }
        tokio::time::sleep(REPAINT_SETTLE).await;
        let state = app.state::<BrowserState>();
        let _switching = state.switch_tab_seq.lock();
        // The tab in front goes on top of whatever is left showing under it. A
        // tab with its video out in picture-in-picture is never hidden (see
        // below), and one opened from it was built *below* it — `outgoing` is
        // put back above a new webview until it is ready — so without this the
        // new tab was the active one and the old tab's page was what showed.
        if state.active_in(&window).as_deref() == Some(incoming.as_str())
            && state.panes_in(&window).is_empty()
        {
            raise_tab(&app, &incoming);
        }
        let still_left = state.active_in(&window).as_deref() != Some(outgoing.as_str())
            && state.panes_in(&window).is_empty()
            && !state.pip_windows.lock().contains_key(&outgoing);
        if still_left {
            if let Some(wv) = app.get_webview(&tab_webview_label(&outgoing)) {
                let _ = wv.hide();
            }
        }
    });
    raised_rx
}

/// Whether the tab's page has painted what it means to show first.
///
/// For a website that is its load having finished. The browser's own pages
/// can have more to fetch after that — the New Tab page's wallpaper comes
/// over IPC once the page is up, and revealing it before then flashed the
/// bare theme colour between the old page and the picture — so they mark
/// `<html data-drift-ready="pending">` and clear it once they have painted.
async fn page_is_ready(app: &AppHandle, id: &str) -> bool {
    let Some(webview) = app.get_webview(&tab_webview_label(id)) else {
        return true;
    };
    let (tx, rx) = tokio::sync::oneshot::channel::<bool>();
    let tx = parking_lot::Mutex::new(Some(tx));
    let evaluated = webview.eval_with_callback(
        "document.documentElement ? document.documentElement.dataset.driftReady !== 'pending' : false",
        move |result: String| {
            if let Some(tx) = tx.lock().take() {
                let _ = tx.send(result.trim() == "true");
            }
        },
    );
    if evaluated.is_err() {
        return true;
    }
    tokio::time::timeout(std::time::Duration::from_millis(250), rx)
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or(false)
}

/// Closes a closed tab's webview when dropped, a couple of frames late, so
/// the tab shown in its place has repainted underneath first. A guard
/// rather than a call at the end so every early return in `close_tab`
/// closes it too.
struct CloseLater(Option<tauri::Webview>);

impl Drop for CloseLater {
    fn drop(&mut self) {
        if let Some(webview) = self.0.take() {
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(REPAINT_SETTLE).await;
                let _ = webview.close();
            });
        }
    }
}

/// `place_tab_in_content_area` for callers that don't already have the
/// current metrics in hand.
pub(crate) fn place_tab_now(app: &AppHandle, id: &str) {
    let window = app.state::<BrowserState>().window_of(id);
    let Ok((width, height)) = content_size(app, &window) else {
        return;
    };
    let (chrome_height, sidebar_inset) = current_metrics(app, &window);
    place_tab_in_content_area(app, id, width, height, chrome_height, sidebar_inset);
}

/// Splits the content area across `panes` — each is shown at its own
/// fractional rect (see `SplitPane`), and every other open tab is hidden.
/// Pass an empty `panes` (or call `clear_split_panes`) to leave split view.
#[tauri::command]
pub fn set_split_panes(
    app: AppHandle,
    webview: tauri::Webview,
    panes: Vec<crate::state::browser_state::SplitPane>,
) -> Result<(), String> {
    let window = crate::browser_window::of_webview(&webview);
    crate::fullscreen::release_window(&app);

    let (width, height) = content_size(&app, &window)?;
    let (chrome_height, sidebar_inset) = current_metrics(&app, &window);
    let state = app.state::<BrowserState>();

    let assigned: std::collections::HashSet<&str> =
        panes.iter().map(|p| p.tab_id.as_str()).collect();
    for tab in state.tabs_in(&window).iter() {
        if !assigned.contains(tab.id.as_str()) {
            if let Some(wv) = app.get_webview(&tab.webview_label()) {
                let _ = wv.hide();
            }
        }
    }

    for pane in &panes {
        if let Some(webview) = app.get_webview(&tab_webview_label(&pane.tab_id)) {
            let left = sidebar_inset + pane.left_frac * width;
            let top = chrome_height + pane.top_frac * height;
            let w = pane.width_frac * width;
            let h = pane.height_frac * height;
            best_effort(
                &format!("position pane for tab {}", pane.tab_id),
                webview.set_position(LogicalPosition::new(left, top)),
            );
            best_effort(
                &format!("size pane for tab {}", pane.tab_id),
                webview.set_size(LogicalSize::new(w, h)),
            );
            best_effort(
                &format!("show pane for tab {}", pane.tab_id),
                webview.show(),
            );
        }
    }

    if panes.is_empty() {
        state.split_panes.lock().remove(&window);
    } else {
        state.split_panes.lock().insert(window, panes);
    }
    Ok(())
}

/// Leaves split view: clears the stored panes and restores the normal
/// single-active-tab display (whichever tab was last active fills the whole
/// content area again, everything else hidden).
#[tauri::command]
pub async fn clear_split_panes(app: AppHandle, webview: tauri::Webview) -> Result<(), String> {
    let window = crate::browser_window::of_webview(&webview);
    let state = app.state::<BrowserState>();
    state.split_panes.lock().remove(&window);
    let active_id = state.active_in(&window);

    reposition_window(&app, &window)?;
    if let Some(id) = active_id {
        switch_tab(app, id).await?;
    }
    Ok(())
}

/// Captures a screenshot of the given tab's current content and emits it to
/// the chrome as `tab-thumbnail { id, dataUrl }`. Best-effort: a failed or
/// skipped capture (non-Windows, or the native call failing) just means the
/// preview shows a stale/placeholder thumbnail — never surfaced as an error.
pub fn capture_tab_thumbnail(app: &AppHandle, id: &str) {
    #[cfg(windows)]
    {
        let Some(webview) = app.get_webview(&tab_webview_label(id)) else {
            return;
        };
        if !app.state::<crate::thumbnails::CaptureGate>().try_begin(id) {
            return;
        }
        let app = app.clone();
        let id = id.to_string();
        let _ = webview.with_webview(move |platform_webview| {
            let Ok(webview2) = (unsafe { platform_webview.controller().CoreWebView2() }) else {
                return;
            };
            crate::thumbnails::capture_and_emit(&webview2, app.clone(), id.clone());
        });
    }
    #[cfg(not(windows))]
    {
        let _ = (app, id);
    }
}

/// Builds and attaches a tab's content webview — shared by `create_tab`
/// (fresh id, fresh `TabInfo`) and `resume_tab_impl` (existing id, existing
/// `TabInfo`, rebuilding after `suspend_tab_impl` tore the webview down to
/// free memory). Neither the id nor the `TabInfo` list are touched here;
/// callers own inserting/updating those and deciding show/hide.
///
/// Must be `async`: `add_child` schedules work on the main thread and blocks
/// waiting for it. Tauri's synchronous (non-async) commands run directly on
/// the thread that handles IPC (the main thread on Windows/WebView2), so a
/// non-async version of this would deadlock itself. Marking it async moves
/// execution onto a worker thread, leaving the main thread free to process
/// the scheduled webview creation.
///
/// Returns the attached webview plus the resolved `url`/initial `title` a
/// `TabInfo` should carry.
async fn attach_tab_webview(
    app: &AppHandle,
    id: &str,
    url: Option<String>,
    incognito: bool,
    keep_above: Option<&str>,
) -> Result<(tauri::Webview, String, String), String> {
    let url = url
        .map(|u| resolve_internal_page(&u))
        .map(|u| usable_plugin_page(app, u));
    let webview_url = match url.as_deref() {
        Some(u) if u == NEW_TAB_URL && incognito => {
            WebviewUrl::App(PathBuf::from("newtab.html?incognito=1"))
        }
        Some(u) if u == NEW_TAB_URL => WebviewUrl::App(PathBuf::from("newtab.html")),
        Some(u) if u == HISTORY_URL => WebviewUrl::App(PathBuf::from("history.html")),
        Some(u) if u == BOOKMARKS_URL => WebviewUrl::App(PathBuf::from("bookmarks.html")),
        Some(u) if u == DOWNLOADS_URL => WebviewUrl::App(PathBuf::from("downloads.html")),
        Some(u) if u == PLUGINS_URL => WebviewUrl::App(PathBuf::from("plugins.html")),
        Some(u) if u == ADBLOCK_STATS_URL => WebviewUrl::App(PathBuf::from("adblock-stats.html")),
        Some(u) if u == SCREENSHOT_URL => WebviewUrl::App(PathBuf::from("screenshot.html")),
        Some(u) if u == PERMISSIONS_URL => WebviewUrl::App(PathBuf::from("permissions.html")),
        Some(u) if u == SAVED_ARTICLES_URL => WebviewUrl::App(PathBuf::from("saved-articles.html")),
        Some(u) if u == SETTINGS_URL => WebviewUrl::App(PathBuf::from("settings.html")),
        Some(u) if u == HIDDEN_URL => WebviewUrl::App(PathBuf::from("hidden.html")),
        Some(u) if plugin_id_of_sentinel(u).is_some() => WebviewUrl::App(PathBuf::from(format!(
            "plugin-page.html?id={}",
            plugin_id_of_sentinel(u).unwrap_or_default()
        ))),
        Some(u) => {
            crate::url_policy::ensure_navigable(u)?;
            WebviewUrl::External(Url::parse(u).map_err(|e| e.to_string())?)
        }
        None if incognito => WebviewUrl::App(PathBuf::from("newtab.html?incognito=1")),
        None => WebviewUrl::App(PathBuf::from("newtab.html")),
    };
    let target_url = url.unwrap_or_else(|| NEW_TAB_URL.to_string());

    // A tab opened straight onto a website is built blank and sent to the
    // address once its request filter is attached (the end of the
    // `with_webview` closure below). Built on the address itself, its first
    // request left before the filter existed: no ad blocking, no HTTPS-Only,
    // no phishing check, and the engine's own identity in the headers.
    #[cfg(windows)]
    let (webview_url, deferred_navigation) = match webview_url {
        WebviewUrl::External(address) if matches!(address.scheme(), "http" | "https") => (
            WebviewUrl::External(Url::parse("about:blank").map_err(|e| e.to_string())?),
            Some(address.to_string()),
        ),
        other => (other, None::<String>),
    };
    #[cfg(not(windows))]
    let deferred_navigation: Option<String> = None;
    if deferred_navigation.is_some() {
        app.state::<BrowserState>()
            .deferred_first_loads
            .lock()
            .insert(id.to_string());
    }

    let label = tab_webview_label(id);

    // Built into whichever browser window the tab belongs to — recorded
    // before this runs by whoever opened it (see `BrowserState::tab_windows`).
    let window_label = app.state::<BrowserState>().window_of(id);
    let window = app
        .get_window(&window_label)
        .ok_or_else(|| format!("window {window_label} not found"))?;
    // WebView2 will not create a webview inside a minimized window
    // (E_INVALIDARG). Links handed over by other programs already restore the
    // window first (lib.rs), but a page opening a window of its own while the
    // browser sat minimized -- `window.open`, a target=_blank click that
    // finished loading late -- simply lost it. Brought back instead.
    if window.is_minimized().unwrap_or(false) {
        let _ = window.unminimize();
    }
    let (width, height) = content_size(app, &window_label)?;
    let (chrome_height, sidebar_inset) = current_metrics(app, &window_label);

    let app_handle = app.clone();
    let event_id = id.to_string();
    let webview_data_dir = app
        .state::<crate::profiles::storage::ProfileWebviewDir>()
        .0
        .clone();
    let (
        force_dark_enabled,
        webrtc_protection_enabled,
        cookie_banners_enabled,
        fingerprint_protection_enabled,
        block_autoplay,
    ) = {
        let settings_state = app.state::<SettingsState>();
        let settings = settings_state.settings.lock();
        (
            settings.force_dark_web_content,
            settings.webrtc_ip_protection,
            settings.block_cookie_banners,
            settings.fingerprint_protection,
            settings.block_autoplay,
        )
    };
    // The browser's own pages are all drawn in the theme, so the window they
    // are built in can be painted in it too, and the white a new webview shows
    // before its first frame never appears. A website is left alone: a page
    // with no background of its own takes this colour as its canvas, and
    // black text on a dark canvas is unreadable.
    let own_page = matches!(webview_url, WebviewUrl::App(_));
    let builder = WebviewBuilder::new(&label, webview_url)
        // Drops on a page are the page's: Tauri's own drop target takes
        // files only and refuses the rest, which broke every drag and drop
        // inside a site (uploads, boards, reordering). See chrome_drop.rs.
        .disable_drag_drop_handler()
        // Ctrl + scroll, and with it a touchpad pinch (Windows sends that as
        // Ctrl + wheel), zooms the page. Tauri leaves it off unless asked, and
        // `install_zoom_tracking` was waiting for an engine zoom that never came.
        // Ctrl + plus / minus / 0 are the browser's own shortcuts
        // (`shortcuts.rs` marks them handled first), so they are not applied twice.
        .zoom_hotkeys_enabled(true)
        .additional_browser_args(crate::state::browser_state::session_browser_args())
        .incognito(incognito)
        .data_directory(webview_data_dir)
        .on_navigation({
            let nav_app = app.clone();
            let nav_tab_id = id.to_string();
            let guard = AppNavGuard::default();
            move |url| {
                if !matches!(url.scheme(), "http" | "https" | "about" | "tauri") {
                    // A mail, phone or magnet link goes on to the engine's
                    // external-link handling, which launches nothing unless
                    // the person clicked it (`external_scheme::allows`). Refusing
                    // it here made a magnet link do nothing at all.
                    if crate::external_scheme::reaches_launcher(url.scheme()) {
                        return true;
                    }
                    // The browser's own error and crash pages, which reach
                    // here as `data:` documents (see `error_page`).
                    if url.scheme() == "data" && crate::error_page::take_document_permit(&nav_tab_id) {
                        return true;
                    }
                    // A file the person dropped onto the tab strip or the
                    // address bar (see `chrome_drop`).
                    if crate::url_policy::is_dropped_file(url) {
                        return true;
                    }
                    log::info!("tab {nav_tab_id}: refused a navigation to a {}: URL", url.scheme());
                    return false;
                }
                let names_app_origin = url.scheme() == "tauri"
                    || url.host_str().is_some_and(crate::url_policy::is_app_host);
                guard.allow(url, names_app_origin, || {
                    nav_app
                        .state::<BrowserState>()
                        .app_nav_permits
                        .lock()
                        .remove(&nav_tab_id)
                })
            }
        })
        .initialization_script(crate::adblock::youtube_ads::BLOCK_SCRIPT)
        .initialization_script(crate::adblock::video_ads::SKIP_SCRIPT)
        .initialization_script(crate::adblock::generic_hide::script())
        .initialization_script(crate::media_control::CONTROL_SCRIPT)
        .initialization_script(if cookie_banners_enabled {
            crate::adblock::cookie_banners::UNLOCK_SCRIPT
        } else {
            ""
        })
        .initialization_script({
            #[cfg(feature = "translation")]
            {
                crate::translation::selection::SELECTION_SCRIPT
            }
            #[cfg(not(feature = "translation"))]
            {
                ""
            }
        })
        .initialization_script(crate::find::FIND_SCRIPT)
        .initialization_script(crate::link_status::LINK_STATUS_SCRIPT)
        .initialization_script(crate::suspension::SUSPENSION_SCRIPT)
        .initialization_script(crate::throttle::THROTTLE_SCRIPT)
        .initialization_script(crate::dark_mode::script(force_dark_enabled))
        .initialization_script(crate::user_agent::brands_script())
        .initialization_script(crate::webrtc::script(webrtc_protection_enabled))
        .initialization_script(crate::fingerprint::script(fingerprint_protection_enabled))
        // The opt-out signals, the approximate position and the warning before
        // a password goes into an http page – see `crate::privacy`.
        .initialization_script(crate::privacy::script_for(app))
        // Stops a page making noise before it has been touched — see
        // `crate::autoplay`. The value here is the global setting; the
        // per-origin decision replaces it on every page load below.
        .initialization_script(crate::autoplay::script(block_autoplay))
        .initialization_script(crate::pip::SUPPRESS_SCRIPT)
        .initialization_script(crate::pip::INSTALL_SCRIPT)
        .on_page_load(move |webview, payload| match payload.event() {
            PageLoadEvent::Started => {
                // The real address of a tab that was built blank has begun
                // loading: from here its events are the page's own again.
                if !is_blank_url(payload.url().as_str()) {
                    app_handle
                        .state::<BrowserState>()
                        .deferred_first_loads
                        .lock()
                        .remove(&event_id);
                }
                // The autoplay rule is per site, and the script injected at
                // webview creation only knows the global setting. Pushed at
                // Started rather than Finished so the decision is in place
                // before the page's own scripts get a chance to call
                // `play()` — a page that autoplays does it immediately.
                apply_autoplay_policy(&app_handle, &webview, payload.url().as_str(), incognito);
                // Dark mode follows the page, not the tab: on for a website
                // when the setting is, off for the browser's own pages. The
                // page's report then takes it off an excepted site.
                crate::dark_mode::apply_for_url(&app_handle, &webview, payload.url().as_str());
                app_handle
                    .state::<BrowserState>()
                    .navigation_timings
                    .start(&event_id);
                // The streams the last page loaded are not this page's.
                if app_handle.state::<crate::downloads::media::MediaSniffer>().clear(&event_id) {
                    crate::browser_window::emit_to_tab_window(
                        &app_handle,
                        &event_id,
                        "media-sniffed",
                        json!({ "tabId": event_id, "count": 0 }),
                    );
                }
                let engine = app_handle.state::<Arc<AdblockEngine>>();
                engine.reset_tab_count(&event_id);
                // Said out loud, so the toolbar's shield starts the new page
                // at zero: it only heard from the counter when something was
                // blocked, and a page that blocked nothing went on showing
                // the previous page's figure.
                crate::browser_window::emit_to_tab_window(&app_handle, &event_id, "adblock-count-changed", json!({ "id": event_id, "tabCount": 0, "total": engine.blocked_count() }),
                );
                crate::browser_window::emit_to_tab_window(&app_handle, &event_id, "tab-loading", json!({ "id": event_id, "loading": true }),
                );
                {
                    let state = app_handle.state::<BrowserState>();
                    let mut activity = state.activity.lock();
                    let entry = activity.entry(event_id.clone()).or_default();
                    entry.has_unsaved_input = false;
                    entry.playing_audio = false;
                    entry.engine_audio = false;
                    entry.element_audio = false;
                    entry.has_played_audio = false;
                }
                let _ = app_handle.emit(
                    "tab-audio-changed",
                    json!({ "id": event_id, "playing": false, "everPlayed": false }),
                );
            }
            PageLoadEvent::Finished => {
                // The blank page a deferred tab is built on is not the page:
                // no history entry, no address-bar update, and the tab it
                // replaces is not let go of until the real one has loaded.
                if is_blank_url(payload.url().as_str())
                    && app_handle
                        .state::<BrowserState>()
                        .deferred_first_loads
                        .lock()
                        .contains(&event_id)
                {
                    return;
                }
                // Lets the tab this one replaced go — see `hide_once_covered`.
                first_load_done(&event_id);
                let loaded_url = payload.url().to_string();
                app_handle
                    .state::<BrowserState>()
                    .navigation_timings
                    .finish(&event_id, &loaded_url);
                if is_blank_url(&loaded_url)
                    && app_handle
                        .state::<BrowserState>()
                        .error_urls
                        .lock()
                        .contains_key(&event_id)
                {
                    crate::browser_window::emit_to_tab_window(&app_handle, &event_id, "tab-loading", json!({ "id": event_id, "loading": false }),
                    );
                    return;
                }
                let (url, title) =
                    if let Some((sentinel, page_title)) = page_identity(&app_handle, &loaded_url) {
                        (sentinel.to_string(), page_title.to_string())
                    } else {
                        if !incognito {
                            app_handle
                                .state::<HistoryState>()
                                .record(loaded_url.clone(), hostname_or_url(&loaded_url));
                        }
                        update_tab_record(&app_handle, &event_id, &loaded_url, None);
                        crate::browser_window::emit_to_tab_window(&app_handle, &event_id, "tab-updated", json!({ "id": event_id, "url": loaded_url }),
                        );
                        ("".to_string(), "".to_string())
                    };
                if !url.is_empty() {
                    update_tab_record(&app_handle, &event_id, &url, Some(&title));
                    crate::browser_window::emit_to_tab_window(&app_handle, &event_id, "tab-updated", json!({ "id": event_id, "url": url, "title": title }),
                    );
                }
                crate::browser_window::emit_to_tab_window(&app_handle, &event_id, "tab-loading", json!({ "id": event_id, "loading": false }),
                );

                let blocking_off = {
                    let state = app_handle.state::<SettingsState>();
                    let settings = state.settings.lock();
                    !settings.adblock_enabled
                        || crate::adblock::allowlist::is_url_allowlisted(
                            &settings.adblock_allowlist,
                            &loaded_url,
                        )
                };
                if !blocking_off {
                    let engine = app_handle.state::<Arc<AdblockEngine>>();
                    let loaded_host = tauri::Url::parse(&loaded_url)
                        .ok()
                        .and_then(|u| u.host_str().map(str::to_string))
                        .unwrap_or_default();
                    let script = crate::adblock::cosmetic::page_script(
                        &engine.page_resources(&loaded_url),
                        None,
                        &loaded_host,
                    );
                    if !script.is_empty() {
                        best_effort(
                            &format!("inject cosmetic filters into tab {event_id}"),
                            webview.eval(&script),
                        );
                    }

                    let engine = engine.inner().clone();
                    let url_for_generic = loaded_url.clone();
                    let webview_for_generic = webview.clone();
                    let tab_for_generic = event_id.clone();
                    best_effort(
                        &format!("collect class/id tokens for tab {event_id}"),
                        webview.eval_with_callback(
                            crate::adblock::cosmetic::COLLECT_TOKENS_SCRIPT,
                            move |result: String| {
                                let Ok(inner) = serde_json::from_str::<String>(&result) else {
                                    return;
                                };
                                let Ok(tokens) = serde_json::from_str::<PageTokens>(&inner) else {
                                    return;
                                };
                                let css = engine.generic_selectors(
                                    &url_for_generic,
                                    &tokens.classes,
                                    &tokens.ids,
                                );
                                let script = crate::adblock::cosmetic::generic_css_script(&css);
                                if script.is_empty() {
                                    return;
                                }
                                best_effort(
                                    &format!(
                                        "inject generic cosmetic CSS into tab {tab_for_generic}"
                                    ),
                                    webview_for_generic.eval(&script),
                                );
                            },
                        ),
                    );
                }

                #[cfg(feature = "translation")]
                crate::commands::translation::maybe_auto_translate(&app_handle, &event_id);

                crate::throttle::reapply_after_load(&app_handle, &event_id);

                // The previous page's feeds go with it, here, rather than by
                // the new page reporting an empty list: that report was a
                // call over the page bridge from every page ever loaded, and
                // on a site with a strict Content-Security-Policy each one is
                // a violation the site can see — and report — naming this
                // browser. Now only a page that actually declares a feed says
                // anything (see `feeds::DETECT_SCRIPT`).
                let had_feeds = app_handle
                    .state::<BrowserState>()
                    .page_feeds
                    .lock()
                    .remove(&event_id)
                    .is_some();
                if had_feeds {
                    crate::browser_window::emit_to_tab_window(&app_handle, &event_id, "tab-feeds-changed", json!({ "id": event_id, "feeds": [] }),
                    );
                }
                // Feed detection (`feeds::DETECT_SCRIPT`) is not run: nothing in
                // the chrome shows feeds any more — the address-bar button
                // that opened `FeedsPanel` is gone, and nothing reads
                // `get_page_feeds` or `tab-feeds-changed` — so every report was
                // a page-bridge call with no reader, and on a strict
                // Content-Security-Policy one the site could see. Bring the
                // eval back here together with a way to open the panel.
                const DETECT_FEEDS: bool = false;
                if DETECT_FEEDS && crate::url_policy::is_web_content(&loaded_url) {
                    best_effort(
                        &format!("detect feeds for tab {event_id}"),
                        webview.eval(crate::feeds::DETECT_SCRIPT),
                    );
                }

                if app_handle
                    .state::<SettingsState>()
                    .settings
                    .lock()
                    .index_page_text
                    && crate::url_policy::is_web_content(&loaded_url)
                {
                    best_effort(
                        &format!("index page text for tab {event_id}"),
                        webview.eval(crate::page_index::EXTRACT_SCRIPT),
                    );
                }

                let plugins_state = app_handle.state::<crate::plugins::storage::PluginsState>();
                let injectable = if crate::url_policy::is_web_content(&loaded_url) {
                    plugins_state.enabled_plugins()
                } else {
                    Vec::new()
                };
                let content_nonce = app_handle
                    .state::<crate::plugins::bridge::ContentScriptNonces>()
                    .issue(&event_id);
                for plugin in injectable {
                    for cs in &plugin.manifest.content_scripts {
                        let matched = cs.matches.iter().any(|pattern| {
                            crate::plugins::manifest::url_matches_pattern(&loaded_url, pattern)
                        });
                        if !matched {
                            continue;
                        }
                        for js_file in &cs.js {
                            let Some(path) =
                                plugins_state.resolve_plugin_file(&plugin.manifest.id, js_file)
                            else {
                                continue;
                            };
                            if let Ok(source) = std::fs::read_to_string(path) {
                                let script = crate::plugins::content_bridge::content_script_wrapper(
                                    &plugin.manifest.id,
                                    &source,
                                    &content_nonce,
                                );
                                best_effort(
                                    &format!(
                                        "inject content script for plugin {}",
                                        plugin.manifest.id
                                    ),
                                    webview.eval(&script),
                                );
                            }
                        }
                    }
                }

                capture_tab_thumbnail(&app_handle, &event_id);

                #[cfg(windows)]
                {
                    let factor =
                        crate::commands::zoom::factor_for_load(&app_handle, &event_id, &loaded_url);
                    if let Some(factor) = factor {
                        let _ = webview.with_webview(move |platform_webview| unsafe {
                            let _ = platform_webview.controller().SetZoomFactor(factor);
                        });
                        // The toolbar's readout follows `tab-zoom-changed`,
                        // and the `ZoomFactorChanged` this causes sends
                        // nothing — `factor_for_load` has already stored the
                        // level, so it reads as no change. A site opening at
                        // its remembered 150% showed the previous page's
                        // figure, or none.
                        crate::browser_window::emit_to_tab_window(&app_handle, &event_id, "tab-zoom-changed", json!({ "id": event_id, "factor": factor }),
                        );
                    }

                    crate::commands::media::apply_muted_state(&app_handle, &webview, &event_id);

                    crate::commands::media::apply_media_settings(&app_handle, &event_id);

                    let app_for_cookies = app_handle.clone();
                    let loaded_url_for_cookies = loaded_url.clone();
                    let _ = webview.with_webview(move |platform_webview| {
                        if let Ok(webview2) =
                            unsafe { platform_webview.controller().CoreWebView2() }
                        {
                            crate::permissions::native::apply_cookie_policy(
                                &webview2,
                                &app_for_cookies,
                                &loaded_url_for_cookies,
                                incognito,
                            );
                        }
                    });
                }

                if let Some(snapshot) = app_handle
                    .state::<BrowserState>()
                    .tab_snapshots
                    .lock()
                    .remove(&event_id)
                {
                    best_effort(
                        &format!("restore scroll/form state for tab {event_id}"),
                        webview.eval(crate::suspension::restore_script(&snapshot)),
                    );
                }
            }
        })
        .on_new_window({
            let app_handle = app.clone();
            let pip_tab_id = id.to_string();
            move |url, features| {
                // `pip_opening` is a page-bridge command: any site can call it,
                // and its next `window.open` then came up as a frameless,
                // always-on-top window with no taskbar entry, loading whatever
                // address it named — outside the ad and threat filtering a tab
                // gets. Document Picture-in-Picture always opens on
                // `about:blank` and is filled in by its opener, so only that is
                // let through. The note is spent on any window either way, so
                // it cannot be saved up for a later one.
                let announced_pip = take_pending_pip(&app_handle, &pip_tab_id);
                if announced_pip && url.scheme() == "about" {
                    match build_pip_window(&app_handle, &pip_tab_id, &url, &features) {
                        Some(window) => return NewWindowResponse::Create { window },
                        None => return NewWindowResponse::Allow,
                    }
                }
                // A page may open the web in a new tab, and `about:blank`. Not
                // `browser://…`: tab creation turns that into one of the
                // browser's own pages (Settings, Hidden bookmarks, an
                // extension's page), which a site has no business opening —
                // `on_navigation` above refuses the same schemes for the tab
                // itself.
                if !matches!(url.scheme(), "http" | "https" | "about") {
                    log::info!("tab {pip_tab_id}: refused a new window for a {}: URL", url.scheme());
                    return NewWindowResponse::Deny;
                }
                if !incognito {
                    if let Some(window) = build_popup_window(&app_handle, &url, &features) {
                        return NewWindowResponse::Create { window };
                    }
                }
                // Into the window the opening tab is in *now* — it may have
                // been dragged into another one since this handler was made.
                let window = crate::browser_window::of_tab(&app_handle, &pip_tab_id);
                open_link_in_new_tab(app_handle.clone(), window, url.to_string(), incognito);
                NewWindowResponse::Deny
            }
        });

    let builder = if own_page {
        let (r, g, b) = crate::page_theme::background_rgb();
        builder.background_color(tauri::window::Color(r, g, b, 255))
    } else {
        builder
    };
    let webview = window
        .add_child(
            builder,
            LogicalPosition::new(sidebar_inset, chrome_height),
            LogicalSize::new(width, height),
        )
        .map_err(|e| e.to_string())?;
    // A new child window lands on top of its siblings, shown, and paints
    // nothing for its first few hundred milliseconds. The tab that is on
    // screen goes straight back above it, so that time is spent out of
    // sight — see `hide_once_covered`, which raises this one once ready.
    if let Some(above) = keep_above {
        raise_tab(app, above);
    }

    #[cfg(windows)]
    {
        let engine = app.state::<Arc<AdblockEngine>>().inner().clone();
        // Before the filter sees its first request: a private tab's blocks
        // stay out of the per-site statistics the ordinary window shows.
        if incognito {
            engine.mark_private(id);
        }
        let cname_resolver = app
            .state::<Arc<crate::adblock::cname::CnameResolver>>()
            .inner()
            .clone();
        let threat_list = app
            .state::<Arc<crate::security::ThreatList>>()
            .inner()
            .clone();
        let app_for_filter = app.clone();
        let webview_for_filter = webview.clone();
        let app_for_downloads = app.clone();
        let id_for_downloads = id.to_string();
        let app_for_shortcuts = app.clone();
        let id_for_shortcuts = id.to_string();
        let app_for_permissions = app.clone();
        let id_for_permissions = id.to_string();
        let app_for_spa = app.clone();
        let id_for_spa = id.to_string();
        let app_for_fullscreen = app.clone();
        let app_for_menu = app.clone();
        let id_for_fullscreen = id.to_string();
        let app_for_error_page = app.clone();
        let id_for_error_page = id.to_string();
        let tracking_prevention = app
            .state::<SettingsState>()
            .settings
            .lock()
            .tracking_prevention
            .clone();
        let app_for_crash_page = app.clone();
        let id_for_crash_page = id.to_string();
        let app_for_close = app.clone();
        let id_for_close = id.to_string();
        let app_for_cleanup = app.clone();
        let app_for_focus = app.clone();
        let id_for_shortcuts_focus = id.to_string();
        crate::commands::zoom::install_zoom_tracking(&webview, app.clone(), id.to_string());
        let deferred_for_navigation = deferred_navigation.clone();
        let _ = webview.with_webview(move |platform_webview| {
            let mut core_for_navigation = None;
            if let Ok(webview2) = unsafe { platform_webview.controller().CoreWebView2() } {
                core_for_navigation = Some(webview2.clone());
                crate::downloads::native::install(&webview2, app_for_downloads, incognito, Some(id_for_downloads));
                crate::permissions::native::install(
                    &webview2,
                    app_for_permissions,
                    incognito,
                    id_for_permissions,
                );
                install_spa_navigation_tracking(&webview2, app_for_spa, id_for_spa, incognito);
                crate::fullscreen::install(&webview2, app_for_fullscreen, id_for_fullscreen);
                crate::context_menu::install(&webview2, app_for_menu, incognito);
                crate::user_agent::install(&webview2);
                crate::privacy::apply_tracking_prevention(&webview2, &tracking_prevention);
                crate::page_dialogs::install(&webview2, app_for_error_page.clone(), id_for_error_page.clone());
                crate::commands::suspension::install_audio_tracking(
                    &webview2,
                    app_for_error_page.clone(),
                    id_for_error_page.clone(),
                );
                crate::error_page::install(&webview2, app_for_error_page, id_for_error_page);
                crate::error_page::install_crash_handler(
                    &webview2,
                    app_for_crash_page,
                    id_for_crash_page,
                );
                {
                    let mut token = 0i64;
                    let _ = unsafe {
                        webview2.add_NewWindowRequested(
                            &webview2_com::NewWindowRequestedEventHandler::create(Box::new(
                                move |_sender, args| {
                                    let Some(args) = args else {
                                        return Ok(());
                                    };
                                    let mut uri_ptr = windows::core::PWSTR::null();
                                    if args.Uri(&mut uri_ptr).is_ok() {
                                        let uri = webview2_com::take_pwstr(uri_ptr);
                                        let allowed = tauri::Url::parse(&uri)
                                            .map(|u| {
                                                matches!(
                                                    u.scheme(),
                                                    "http" | "https" | "about" | "tauri"
                                                )
                                            })
                                            .unwrap_or(false);
                                        if !allowed {
                                            let _ = args.SetHandled(true);
                                        }
                                    }
                                    Ok(())
                                },
                            )),
                            &mut token,
                        )
                    };
                }
                {
                    let mut token = 0i64;
                    let _ = unsafe {
                        webview2.add_WindowCloseRequested(
                            &webview2_com::WindowCloseRequestedEventHandler::create(Box::new(
                                move |_sender, _args| {
                                    let opened_by_script = app_for_close
                                        .state::<BrowserState>()
                                        .script_opened_tabs
                                        .lock()
                                        .contains(&id_for_close);
                                    if opened_by_script {
                                        crate::browser_window::emit_to_tab_window(&app_for_close, &id_for_close, "tab-close-requested", json!({ "id": &id_for_close }),
                                        );
                                    }
                                    Ok(())
                                },
                            )),
                            &mut token,
                        )
                    };
                }
                // Before the page can ask: a frame's link to `ms-msdt:` or
                // `search-ms:` is answered here, not by a system prompt.
                crate::external_scheme::install(&webview2);
                if !incognito {
                    crate::security::cleanup::run_startup_cleanup_if_needed(
                        &webview2,
                        &app_for_cleanup,
                    );
                }
            }
            crate::shortcuts::install(
                &platform_webview.controller(),
                app_for_shortcuts,
                id_for_shortcuts,
            );
            install_overlay_dismiss_on_page_focus(
                &platform_webview.controller(),
                app_for_focus,
                id_for_shortcuts_focus,
            );
            crate::adblock::webview_filter::install(
                webview_for_filter,
                platform_webview,
                engine,
                cname_resolver,
                threat_list,
                app_for_filter,
            );
            // Everything above is attached, so the address now goes out through
            // the filter like every later request of this tab.
            if let (Some(core), Some(address)) = (core_for_navigation, deferred_for_navigation) {
                let _ = unsafe { core.Navigate(&windows::core::HSTRING::from(address)) };
            }
        });
    }

    let current_url = webview.url().map_err(|e| e.to_string())?;
    let initial_title = if target_url == NEW_TAB_URL {
        "New Tab".to_string()
    } else if target_url == HISTORY_URL {
        "History".to_string()
    } else if target_url == BOOKMARKS_URL {
        "Bookmarks".to_string()
    } else if target_url == DOWNLOADS_URL {
        "Downloads".to_string()
    } else if target_url == PLUGINS_URL {
        "Extensions".to_string()
    } else if target_url == ADBLOCK_STATS_URL {
        "Tracker Activity".to_string()
    } else if target_url == SCREENSHOT_URL {
        "Screenshot".to_string()
    } else if target_url == PERMISSIONS_URL {
        "Site Permissions".to_string()
    } else if target_url == SAVED_ARTICLES_URL {
        "Saved Articles".to_string()
    } else if target_url == SETTINGS_URL {
        "Settings".to_string()
    } else if target_url == HIDDEN_URL {
        "Hidden bookmarks".to_string()
    } else if let Some(id) = plugin_id_of_sentinel(&target_url) {
        app.state::<crate::plugins::storage::PluginsState>()
            .get(id)
            .map(|p| p.manifest.name)
            .unwrap_or_else(|| "Plugin".to_string())
    } else {
        // The address a deferred tab is on its way to, not the blank page it is
        // built on.
        hostname_or_url(deferred_navigation.as_deref().unwrap_or(current_url.as_ref()))
    };

    Ok((webview, target_url, initial_title))
}

/// Fires a `create_tab` off in the background for a link opened via the
/// native "open in new tab"/"open in new window" context-menu items (see the
/// `on_new_window` handler in `attach_tab_webview`). Deliberately a plain
/// top-level function rather than inlined at the call site: that handler is
/// itself installed *inside* `attach_tab_webview`, and `create_tab` calls
/// back into `attach_tab_webview` — spawning the `create_tab(...).await`
/// future directly there makes rustc try to prove `attach_tab_webview`'s own
/// opaque return type is `Send` in terms of itself while it's still being
/// resolved, which it can't do ("cannot satisfy ... Send"). Routing the
/// spawn through this separate function breaks that direct self-reference.
/// Builds the window Drift's Picture-in-Picture content goes into.
///
/// Left to the default implementation this arrives as an ordinary browser
/// popup: full-size, with a title bar and an address bar reading
/// `about:blank`, behind whatever else is on screen. A floating player is
/// none of those things — hence a window built here instead: small, framed
/// only by its own content, always on top, and out of the taskbar.
///
/// The size the page asked for (`documentPictureInPicture.requestWindow`)
/// arrives in `features`; the fallback matches `crate::pip`'s own default.
/// On Windows the new webview *must* share the opener's environment, which
/// is what `with_environment` is doing — without it the window fails to
/// build and the caller falls back to the default popup.
/// Keeps `BrowserState::tabs` current with what a tab is actually showing.
///
/// The URL and title were only ever emitted to the frontend, which kept its
/// own copy — so the Rust-side record stayed at whatever the tab was created
/// with, "New Tab" forever. That was invisible while nothing in Rust read
/// it; the media panel (`commands::media::list_audible_tabs`) reads it, and
/// listed every playing tab as "New Tab".
fn update_tab_record(app: &AppHandle, id: &str, url: &str, title: Option<&str>) {
    let state = app.state::<BrowserState>();
    let mut tabs = state.tabs.lock();
    let Some(tab) = tabs.iter_mut().find(|tab| tab.id == id) else {
        return;
    };
    if !url.is_empty() {
        tab.url = url.to_string();
    }
    if let Some(title) = title.filter(|t| !t.is_empty()) {
        tab.title = title.to_string();
    }
}

#[cfg(windows)]
fn build_pip_window(
    app: &AppHandle,
    tab_id: &str,
    url: &tauri::Url,
    features: &tauri::webview::NewWindowFeatures,
) -> Option<tauri::WebviewWindow> {
    let size = features.size().unwrap_or(LogicalSize::new(400.0, 269.0));
    let label = format!(
        "pip-{tab_id}-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    );
    tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::External(url.clone()))
        .initialization_script(crate::pip::SUPPRESS_SCRIPT)
        .title("Picture in picture")
        .inner_size(size.width, size.height)
        .min_inner_size(240.0, 160.0)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(true)
        .with_environment(features.opener().environment.clone())
        .build()
        .map_err(|e| log::warn!("could not build the picture-in-picture window: {e}"))
        .ok()
        .inspect(|window| {
            app.state::<BrowserState>()
                .pip_windows
                .lock()
                .insert(tab_id.to_string(), window.label().to_string());

            let app_for_close = app.clone();
            let tab_id = tab_id.to_string();
            let label = window.label().to_string();
            window.on_window_event(move |event| {
                if !matches!(event, tauri::WindowEvent::Destroyed) {
                    return;
                }
                let state = app_for_close.state::<BrowserState>();
                let mut windows = state.pip_windows.lock();
                if windows
                    .get(&tab_id)
                    .is_some_and(|current| *current == label)
                {
                    windows.remove(&tab_id);
                }
            });
        })
}

/// Takes down the Picture-in-Picture window `id` opened, if it has one.
///
/// Every path that destroys a tab's content webview has to call this. The
/// window is undecorated, always on top and off the taskbar, and the
/// document inside it dies with the tab — so left behind it is a rectangle
/// over every other application that the user has no way to close. The
/// normal way out, `commands::media::pip_left`, is the *page* reporting its
/// own exit, which a page that no longer exists cannot do.
///
/// `pip_pending` goes too: it is the note that a PiP window was asked for,
/// and there is nothing left to ask for.
pub(crate) fn close_pip_window_for_tab(app: &AppHandle, id: &str) {
    let state = app.state::<BrowserState>();
    let label = state.pip_windows.lock().remove(id);
    state.pip_pending.lock().remove(id);
    state.pip_armed.lock().remove(id);
    let Some(label) = label else { return };
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.destroy();
    }
}

/// A real window for a page's popup: `window.open` asked for a size, which
/// is how sign-in and payment windows are opened ("Sign in with Google", VK
/// ID, Apple, PayPal, 3-D Secure). A plain `target=_blank` link asks for no
/// size and still becomes a tab, which is also Chrome's line.
///
/// Every `window.open` used to become a tab. A tab has no `window.opener`,
/// so a sign-in popup had no way to hand its result back to the page that
/// opened it: the login went through in the new tab and the original page
/// sat waiting for an answer that could never arrive. Created through
/// `NewWindowResponse::Create` in the opener's environment, the window is
/// the popup WebView2 was asked for, opener and all.
#[cfg(windows)]
fn build_popup_window(
    app: &AppHandle,
    url: &tauri::Url,
    features: &tauri::webview::NewWindowFeatures,
) -> Option<tauri::WebviewWindow> {
    let size = features.size()?;
    static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let label = format!(
        "popup-{}",
        NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    );
    let mut builder = tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::External(url.clone()))
        // Drops on a page are the page's: Tauri's own drop target takes
        // files only and refuses the rest, which broke every drag and drop
        // inside a site (uploads, boards, reordering). See chrome_drop.rs.
        .disable_drag_drop_handler()
        // The same identity as a tab: the request headers already say Drift
        // (the filter below), and a popup whose script still read "Edg/" or
        // "Microsoft Edge" contradicted them -- the mismatch bot checks look for.
        .initialization_script(crate::user_agent::brands_script())
        .title(url.host_str().unwrap_or_default())
        .inner_size(size.width.max(240.0), size.height.max(160.0))
        .resizable(true)
        .with_environment(features.opener().environment.clone());
    builder = match features.position() {
        Some(at) => builder.position(at.x, at.y),
        None => builder.center(),
    };
    let window = builder
        .build()
        .map_err(|e| log::warn!("could not open a popup window: {e}"))
        .ok()?;

    // The same ad filtering a tab has, and `window.close()` doing what it
    // says -- a sign-in popup closes itself once it has answered.
    let engine = app.state::<Arc<AdblockEngine>>().inner().clone();
    let cname_resolver = app
        .state::<Arc<crate::adblock::cname::CnameResolver>>()
        .inner()
        .clone();
    let threat_list = app
        .state::<Arc<crate::security::ThreatList>>()
        .inner()
        .clone();
    let webview: tauri::Webview = window.as_ref().clone();
    let webview_for_filter = webview.clone();
    let app_for_filter = app.clone();
    let window_for_close = window.clone();
    let _ = webview.with_webview(move |platform_webview| {
        if let Ok(core) = unsafe { platform_webview.controller().CoreWebView2() } {
            crate::user_agent::install(&core);
            let mut token = 0i64;
            let _ = unsafe {
                core.add_WindowCloseRequested(
                    &webview2_com::WindowCloseRequestedEventHandler::create(Box::new(
                        move |_sender, _args| {
                            let _ = window_for_close.destroy();
                            Ok(())
                        },
                    )),
                    &mut token,
                )
            };
        }
        crate::adblock::webview_filter::install(
            webview_for_filter,
            platform_webview,
            engine,
            cname_resolver,
            threat_list,
            app_for_filter,
        );
    });
    Some(window)
}

#[cfg(not(windows))]
fn build_popup_window(
    _app: &AppHandle,
    _url: &tauri::Url,
    _features: &tauri::webview::NewWindowFeatures,
) -> Option<tauri::WebviewWindow> {
    None
}

#[cfg(not(windows))]
fn build_pip_window(
    _app: &AppHandle,
    _tab_id: &str,
    _url: &tauri::Url,
    _features: &tauri::webview::NewWindowFeatures,
) -> Option<tauri::WebviewWindow> {
    None
}

/// Claims this tab's pending Picture-in-Picture window request, if there is
/// a fresh one. Consuming it (rather than just reading it) is what keeps a
/// single "open PiP" click from letting a *later* popup out into its own
/// window, and the age check covers a request that never arrived at all —
/// Document PiP being unavailable, or the page having no video to hand.
fn take_pending_pip(app: &AppHandle, tab_id: &str) -> bool {
    const WINDOW: std::time::Duration = std::time::Duration::from_secs(5);
    let state = app.state::<BrowserState>();
    let mut pending = state.pip_pending.lock();
    match pending.get(tab_id) {
        Some(at) if at.elapsed() < WINDOW => {
            pending.remove(tab_id);
            true
        }
        Some(_) => {
            pending.remove(tab_id);
            false
        }
        None => false,
    }
}

fn open_link_in_new_tab(app: AppHandle, window: String, url: String, incognito: bool) {
    tauri::async_runtime::spawn(async move {
        let focus = app
            .state::<SettingsState>()
            .settings
            .lock()
            .focus_tab_opened_from_link;
        if let Ok(tab) =
            create_tab_in(app.clone(), &window, Some(url), Some(incognito), Some(!focus)).await
        {
            app.state::<BrowserState>()
                .script_opened_tabs
                .lock()
                .insert(tab.id);
        }
    });
}

/// Decides, for one tab, whether a navigation onto the app's own origin is
/// the browser's doing or a page's.
///
/// Allowed: the webview's very first navigation (the page it was built
/// with), one announced through `app_nav_permits` (Home, `navigate_internal`),
/// and a return to an app page this tab has already legitimately shown --
/// Back to New Tab, Forward again, Reload on the bookmarks page. WebView2
/// asks the navigation handler about history moves and reloads too, and
/// refusing those made Back from a site to New Tab, and Reload on any of the
/// browser's pages, do nothing at all. A page can at most send its tab back
/// to a page that tab already showed, never to one of its choosing.
///
/// "First" means the first navigation of any kind. It used to be the first
/// onto the app origin, so a tab opened straight onto a website let that
/// site move it onto any app page once.
#[derive(Default)]
struct AppNavGuard {
    started: std::sync::atomic::AtomicBool,
    visited: std::sync::Mutex<std::collections::HashSet<String>>,
}

impl AppNavGuard {
    fn allow(&self, url: &tauri::Url, names_app_origin: bool, take_permit: impl FnOnce() -> bool) -> bool {
        // A blank placeholder (the error page's `NavigateToString`, a fresh
        // webview's initial document) is nobody's page and uses up nothing.
        if url.scheme() == "about" {
            return true;
        }
        let first = !self.started.swap(true, std::sync::atomic::Ordering::Relaxed);
        if !names_app_origin {
            return true;
        }
        let mut key = url.clone();
        key.set_fragment(None);
        let key = key.to_string();
        let mut visited = self.visited.lock().unwrap_or_else(|e| e.into_inner());
        let allowed = first || visited.contains(&key) || take_permit();
        if allowed {
            visited.insert(key);
        }
        allowed
    }
}

/// Navigates an existing tab's webview to the bundled New Tab page in-place,
/// without opening an additional tab. Used by the Home button when homepage
/// is "browser://newtab" — the address bar's navigate_to rejects browser://
/// (unknown scheme), and open-new-tab would create an unwanted extra tab.
#[tauri::command]
pub fn reset_tab_to_newtab(app: AppHandle, id: String) -> Result<(), String> {
    let webview = app
        .get_webview(&tab_webview_label(&id))
        .ok_or_else(|| format!("tab {id} not found"))?;

    // The chrome's own webview, not `get_webview_window`: that returns None
    // once the window holds any other webview (every tab, the overlay), so
    // the Home button failed with "main window not found" -- silently, in
    // every real session.
    let base = app
        .get_webview("main")
        .ok_or("main webview not found")?
        .url()
        .map_err(|e| e.to_string())?;

    let incognito = app
        .state::<BrowserState>()
        .tabs
        .lock()
        .iter()
        .any(|t| t.id == id && t.incognito);
    let target = if incognito {
        "newtab.html?incognito=1"
    } else {
        "newtab.html"
    };

    let url = base.join(target).map_err(|e| e.to_string())?;
    app.state::<BrowserState>()
        .app_nav_permits
        .lock()
        .insert(id.clone());
    let result = webview.navigate(url).map_err(|e| e.to_string());
    if result.is_err() {
        app.state::<BrowserState>()
            .app_nav_permits
            .lock()
            .remove(&id);
    }
    result
}

/// Moves the calling tab from one of the browser's own pages to another --
/// the Bookmarks page's "Hidden" entry, and the hidden page's way back.
///
/// Those were plain `<a href="hidden.html">` links, and the tab's navigation
/// guard refuses every move onto an app page that it was not told to expect
/// (see `app_nav_permits`) -- rightly, since a web page must never reach one.
/// So the click did nothing at all: "hidden bookmarks do not open". The page
/// asks here instead; the destination is picked from a fixed list, never a
/// URL the page supplies, and the permit is issued only for this one move.
#[tauri::command]
pub fn navigate_internal(
    app: AppHandle,
    webview: tauri::Webview,
    page: String,
) -> Result<(), String> {
    let target = match page.as_str() {
        "hidden" => "hidden.html",
        "bookmarks" => "bookmarks.html",
        _ => return Err(format!("no internal page {page}")),
    };
    let id = crate::suspension::tab_id_from_label(&webview)?;
    let current = webview.url().map_err(|e| e.to_string())?;
    if !current.host_str().is_some_and(crate::url_policy::is_app_host) {
        return Err("only the browser's own pages may do this".into());
    }
    let url = current.join(target).map_err(|e| e.to_string())?;
    app.state::<BrowserState>()
        .app_nav_permits
        .lock()
        .insert(id.clone());
    let result = webview.navigate(url).map_err(|e| e.to_string());
    if result.is_err() {
        app.state::<BrowserState>().app_nav_permits.lock().remove(&id);
    }
    result
}

/// Tells a tab's autoplay script what this origin is allowed to do.
///
/// The global setting is the rule; a per-site `Allow` in Site permissions is
/// the exemption, and a per-site `Deny` blocks even with the setting off.
/// Incognito never consults the store — matching how every other permission
/// behaves there (see `permissions::native::install`) — so the global setting
/// stands alone.
fn apply_autoplay_policy(app: &AppHandle, webview: &tauri::Webview, url: &str, incognito: bool) {
    let blocked_by_default = app.state::<SettingsState>().settings.lock().block_autoplay;

    let blocked = if incognito {
        blocked_by_default
    } else {
        // The URL comes from the load event rather than from asking the
        // webview: at this point the document is still arriving, and
        // `webview.url()` is a separate question about what the surface is
        // currently showing. Taking the origin from the page being loaded is
        // what makes this the policy for the site about to run.
        match crate::commands::zoom::origin_of(url) {
            Some(origin) => match app
                .state::<crate::permissions::storage::PermissionsState>()
                .get(
                    &origin,
                    crate::permissions::storage::PermissionKind::Autoplay,
                ) {
                crate::permissions::storage::PermissionValue::Allow => false,
                crate::permissions::storage::PermissionValue::Deny => true,
                crate::permissions::storage::PermissionValue::Ask => blocked_by_default,
            },
            None => blocked_by_default,
        }
    };

    let _ = webview.eval(crate::autoplay::set_blocked_call(blocked));
}

/// Runs a snippet against `window.__driftForceDark` in a tab's content
/// webview. Everything Rust says to `dark_mode.rs`'s script goes through
/// `eval` rather than an event: an event listener registered from a real
/// website's JS context is rejected by the ACL (see that module's doc
/// comment), which is exactly why the per-site toggle used to do nothing.
/// Missing webview or missing hook (an internal page, or a document that
/// bailed out before installing it) is a no-op, not an error.
fn eval_force_dark(app: &AppHandle, id: &str, call: &str) {
    if let Some(webview) = app.get_webview(&tab_webview_label(id)) {
        let _ = webview.eval(format!(
            "window.__driftForceDark && window.__driftForceDark.{call}"
        ));
    }
}

/// Flips the per-site force-dark exception for a tab's current origin. The
/// script applies or removes the filter immediately and reports the new
/// state back via `report_site_force_dark`.
#[tauri::command]
pub fn toggle_site_force_dark(app: AppHandle, id: String) -> Result<(), String> {
    eval_force_dark(&app, &id, "toggleSite()");
    Ok(())
}

/// Asks a tab's dark_mode.rs script to report its current per-site exception
/// state via a "site-force-dark-state" event back to the chrome window.
#[tauri::command]
pub fn request_site_force_dark_state(app: AppHandle, id: String) -> Result<(), String> {
    eval_force_dark(&app, &id, "reportState()");
    Ok(())
}

/// Pushes a changed `force_dark_web_content` setting into every open tab, so
/// they apply/drop the filter without needing a reload. Each tab still
/// honours its own per-site exception — see `setGlobal` in `dark_mode.rs`.
pub fn apply_force_dark_to_all_tabs(app: &AppHandle, enabled: bool) {
    let ids: Vec<String> = app
        .state::<BrowserState>()
        .tabs
        .lock()
        .iter()
        .map(|t| t.id.clone())
        .collect();
    for id in ids {
        // Applied here for every tab rather than left to each page's report:
        // a page now speaks up only for a site it has an exception for (see
        // `dark_mode::TEMPLATE`), and that report turns it back off.
        if let Some(webview) = app.get_webview(&tab_webview_label(&id)) {
            let url = webview.url().map(|u| u.to_string()).unwrap_or_default();
            crate::dark_mode::set_auto_dark(&webview, crate::dark_mode::wanted_for_url(enabled, &url));
        }
        eval_force_dark(app, &id, &format!("setGlobal({enabled})"));
    }
}

/// Pushed by `eval` rather than broadcast as an event, for the same reason
/// `apply_force_dark_to_all_tabs` above is: page-context JS on a remote
/// origin has no event-API grant, so an open tab would otherwise only pick
/// the setting up on its next navigation. The script is always installed and
/// only gated on this flag (see `crate::webrtc`), so this reaches tabs that
/// were opened while the setting was off.
pub fn apply_fingerprint_protection_to_all_tabs(app: &AppHandle, enabled: bool) {
    let ids: Vec<String> = app
        .state::<BrowserState>()
        .tabs
        .lock()
        .iter()
        .map(|t| t.id.clone())
        .collect();
    for id in ids {
        if let Some(webview) = app.get_webview(&tab_webview_label(&id)) {
            let _ = webview.eval(format!(
                "window.__driftFingerprint && window.__driftFingerprint.setEnabled({enabled})"
            ));
        }
    }
}

pub fn apply_webrtc_protection_to_all_tabs(app: &AppHandle, enabled: bool) {
    let ids: Vec<String> = app
        .state::<BrowserState>()
        .tabs
        .lock()
        .iter()
        .map(|t| t.id.clone())
        .collect();
    for id in ids {
        if let Some(webview) = app.get_webview(&tab_webview_label(&id)) {
            let _ = webview.eval(format!(
                "window.__driftWebrtc && window.__driftWebrtc.setEnabled({enabled})"
            ));
        }
    }
}

/// Reported by `dark_mode.rs` whenever a page's per-site exception state is
/// established or changed. Trusts only the calling webview's own label for
/// the tab id, same as `commands::media`'s `pip_left` — the chrome uses the
/// id to ignore reports from tabs that aren't the active one.
#[tauri::command]
pub fn report_site_force_dark(
    app: AppHandle,
    webview: tauri::Webview,
    disabled: bool,
) -> Result<(), String> {
    let id = crate::suspension::tab_id_from_label(&webview)?;
    crate::dark_mode::apply_reported(&app, &webview, disabled);
    crate::browser_window::emit_to_tab_window(&app, &id, "site-force-dark-state", serde_json::json!({ "id": id, "disabled": disabled }),
    );
    Ok(())
}

#[tauri::command]
/// `background` creates the tab without switching to it — used for a link
/// opened in a new tab when `Settings::focus_tab_opened_from_link` is off,
/// which is how every other browser behaves by default. Absent means
/// foreground, so no existing caller changes behaviour.
pub async fn create_tab(
    app: AppHandle,
    webview: tauri::Webview,
    url: Option<String>,
    incognito: Option<bool>,
    background: Option<bool>,
) -> Result<TabInfo, String> {
    let window = crate::browser_window::of_webview(&webview);
    create_tab_in(app, &window, url, incognito, background).await
}

/// `create_tab` into a given browser window, for callers that are not that
/// window's own chrome.
pub(crate) async fn create_tab_in(
    app: AppHandle,
    window: &str,
    url: Option<String>,
    incognito: Option<bool>,
    background: Option<bool>,
) -> Result<TabInfo, String> {
    let incognito = incognito.unwrap_or_else(|| crate::browser_window::is_incognito_window(window));
    if incognito && !crate::webview2_runtime::supports_private_mode() {
        return Err(crate::webview2_runtime::PRIVATE_MODE_UNAVAILABLE.to_string());
    }
    let background = background.unwrap_or(false);
    let state = app.state::<BrowserState>();

    let id = {
        let mut next_id = state.next_id.lock();
        *next_id += 1;
        next_id.to_string()
    };
    state.tab_windows.lock().insert(id.clone(), window.to_string());

    // The tab being left stays on screen until the new one has painted its
    // first page. Hiding it up front (as this used to) left nothing at all in
    // the content area while the webview was built and before it painted —
    // and with a transparent window, "nothing" is the desktop showing
    // through. See `hide_once_covered`.
    let outgoing = (!background && state.panes_in(window).is_empty())
        .then(|| state.active_in(window))
        .flatten();
    let first_load = (!background).then(|| expect_first_load(&id));

    let keep_above = if background {
        state.active_in(window)
    } else {
        outgoing.clone()
    };
    let building = std::time::Instant::now();
    let attached = attach_tab_webview(&app, &id, url, incognito, keep_above.as_deref()).await;
    let (webview, target_url, initial_title) = match attached {
        Ok(attached) => attached,
        Err(e) => {
            state.tab_windows.lock().remove(&id);
            FIRST_LOADS.lock().remove(&id);
            return Err(e);
        }
    };
    // How long building the page's webview takes – the stall a person feels
    // when a tab opens, since the window's thread is busy for all of it.
    log::info!("tab {id}: webview built in {}ms", building.elapsed().as_millis());

    let tab = TabInfo {
        id: id.clone(),
        url: target_url,
        title: initial_title,
        incognito,
    };

    if !background {
        for existing in state.tabs_in(window).iter() {
            if outgoing.as_deref() == Some(existing.id.as_str()) {
                continue;
            }
            if let Some(wv) = app.get_webview(&existing.webview_label()) {
                let _ = wv.hide();
            }
        }
    }
    state.tabs.lock().push(tab.clone());
    if !background {
        state.set_active_in(window, Some(id.clone()));
    }
    state.activity.lock().insert(id, TabActivity::default());
    if background {
        // `attach_tab_webview` hands back a *visible* webview — `add_child`
        // creates it shown, which is why `resume_tab_impl` hides its own
        // result too. Without this the background branch above did the
        // bookkeeping right and the screen wrong: the tab strip stayed on
        // the current tab and `active_tab_id` never moved, but the new
        // webview was sitting over the content area, so opening a link in a
        // background tab looked exactly like being thrown into it.
        webview.hide().map_err(|e| e.to_string())?;
    } else {
        webview.show().map_err(|e| e.to_string())?;
        if let Some(outgoing) = outgoing {
            let raised = hide_once_covered(&app, window.to_string(), outgoing, tab.id.clone(), first_load);
            // A blank New Tab page is the browser's own and is up within a
            // frame or two, so the chrome is told about the tab only once its
            // page is on screen: the tab appearing in the strip and the page
            // changing happen together, instead of the strip moving first and
            // the page following a beat later. A website can take as long as
            // it likes to load, so those are announced at once.
            if tab.url == NEW_TAB_URL {
                let _ = tokio::time::timeout(std::time::Duration::from_millis(600), raised).await;
            }
        }
    }

    let mut payload = serde_json::to_value(&tab).unwrap_or_else(|_| json!({}));
    if let Some(object) = payload.as_object_mut() {
        object.insert("background".to_string(), json!(background));
    }
    let _ = app.emit_to(window, "tab-created", payload);

    Ok(tab)
}

/// Adds a tab to the tab strip *without* building a webview for it —
/// already born into `BrowserState.suspended`, exactly like a tab
/// `suspend_tab_impl` tore down after sitting idle, so switching to it later
/// goes through the ordinary `resume_tab_impl` path (see that function's
/// doc comment: it only ever needs a `TabInfo` already in `state.tabs` plus
/// a `suspended` membership check, and doesn't care whether a webview ever
/// existed for this id before).
///
/// Used by session restore (`TabSystemContext.tsx`'s `restorePendingSession`)
/// for every saved tab except the one that becomes active: relaunching with
/// twenty saved tabs used to mean twenty live WebView2 renderer processes
/// spun up back-to-back before the window was even usable, all but one of
/// which the user hadn't looked at yet. `title` is taken as given (the
/// session's own saved title) rather than derived from the URL the way
/// `create_tab`'s `initial_title` is, since there is no page to derive it
/// from yet — once the user switches to it, `resume_tab_impl`'s
/// `attach_tab_webview` call replaces both `url` and `title` with whatever
/// the real page turns out to be.
///
/// Deliberately does *not* emit `tab-created`: that event's listener
/// (`useTabs.ts`) unconditionally makes the tab it names active, which is
/// exactly what every placeholder here must not do. The frontend appends
/// the returned `TabInfo` to its own list directly instead (see
/// `useTabs.ts`'s `openRestoredTab`).
#[tauri::command]
pub fn create_suspended_tab(
    app: AppHandle,
    webview: tauri::Webview,
    url: String,
    title: String,
    incognito: bool,
) -> Result<TabInfo, String> {
    // Same gate `create_tab` applies, and for the same reason: on a WebView2
    // runtime older than `supports_private_mode`'s cutoff, wry's incognito
    // flag is silently dropped and the tab falls back to the shared, on-disk
    // profile directory while the UI still calls it private — "the worst
    // possible failure for this particular feature" (see
    // `webview2_runtime.rs`). This entry point builds a `TabInfo` directly
    // rather than routing through `create_tab`, so without this check here
    // too, `resume_tab_impl` (via `switch_tab`) would build exactly that
    // unprotected incognito webview the check exists to prevent.
    if incognito && !crate::webview2_runtime::supports_private_mode() {
        return Err(crate::webview2_runtime::PRIVATE_MODE_UNAVAILABLE.to_string());
    }
    let state = app.state::<BrowserState>();
    let id = {
        let mut next_id = state.next_id.lock();
        *next_id += 1;
        next_id.to_string()
    };
    let tab = TabInfo {
        id: id.clone(),
        url,
        title,
        incognito,
    };
    state
        .tab_windows
        .lock()
        .insert(id.clone(), crate::browser_window::of_webview(&webview));
    state.tabs.lock().push(tab.clone());
    state.suspended.lock().insert(id.clone());
    crate::browser_window::emit_to_tab_window(&app, &id, "tab-suspended", json!({ "id": id }));
    Ok(tab)
}

/// Tears down a tab's content webview to free its WebView2 process/renderer
/// memory, keeping the `TabInfo` around (so the tab bar keeps showing it,
/// dimmed) and recording it in `BrowserState.suspended`. Refuses to suspend
/// the currently active tab, since that would show a blank torn-down webview
/// until something asked for it to resume.
///
/// Captures scroll position and form field values first (see
/// `suspension::SUSPENSION_SCRIPT`'s `capture()`): triggers the page's own
/// capture via `eval`, then waits for the resulting `save_tab_snapshot` call
/// (page JS calling back into Rust) to land before actually closing the
/// webview.
///
/// `eval` is fire-and-forget from Rust's side, so this used to be a flat
/// 200ms sleep and simply hoped the round trip beat it — any page busy
/// enough to miss that window lost the user's scroll position and
/// half-filled forms silently. The wait is now a real acknowledgement
/// (`BrowserState::snapshot_waiters`), so it returns as soon as the capture
/// lands however long that takes, up to `SNAPSHOT_TIMEOUT`. The timeout is
/// only a backstop for pages that can never answer — an error page, a PDF
/// view, a wedged renderer — and is logged when it fires, since silently
/// dropping user data was the whole problem.
pub(crate) async fn suspend_tab_impl(app: &AppHandle, id: &str) -> Result<(), String> {
    if app.state::<BrowserState>().is_active_tab(id) {
        return Err("cannot suspend the active tab".to_string());
    }
    if app.state::<BrowserState>().suspended.lock().contains(id) {
        return Ok(());
    }
    let Some(webview) = app.get_webview(&tab_webview_label(id)) else {
        return Ok(());
    };

    capture_tab_thumbnail(app, id);

    let rx = app.state::<BrowserState>().register_snapshot_waiter(id);

    if let Err(e) = webview.eval("window.__driftSuspension && window.__driftSuspension.capture()") {
        log::warn!("could not request state capture for tab {id}: {e}");
        app.state::<BrowserState>().clear_snapshot_waiter(id);
    } else {
        let snapshot = tokio::time::timeout(SNAPSHOT_TIMEOUT, rx);
        let thumbnail_settle = tokio::time::sleep(THUMBNAIL_SETTLE);
        let (snapshot_result, ()) = tokio::join!(snapshot, thumbnail_settle);
        if snapshot_result.is_err() {
            log::warn!(
                "tab {id} did not return its scroll/form state within {:?}; \
                 suspending without it",
                SNAPSHOT_TIMEOUT
            );
            app.state::<BrowserState>().clear_snapshot_waiter(id);
        }
    }

    if app.state::<BrowserState>().is_active_tab(id) {
        return Ok(());
    }

    if !app.state::<BrowserState>().mark_suspended_if_open(id) {
        return Ok(());
    }
    close_pip_window_for_tab(app, id);
    if let Err(e) = webview.close() {
        log::warn!("failed to tear down webview for suspended tab {id}: {e}");
    }
    crate::browser_window::emit_to_tab_window(app, id, "tab-suspended", json!({ "id": id }));
    Ok(())
}

/// Rebuilds a suspended tab's webview, restoring its last-known URL (and,
/// best-effort, scroll position/form data captured by `suspend_tab_impl` —
/// see `attach_tab_webview`'s `on_page_load` handler). No-op if the tab
/// isn't actually suspended. Leaves the rebuilt webview hidden; callers
/// (`switch_tab`) decide whether to show it.
pub(crate) async fn resume_tab_impl(app: &AppHandle, id: &str) -> Result<(), String> {
    // Serialized per tab id, held for the whole function — not just a
    // check, because two concurrent resumes for the same tab (a rapid
    // double-click on a suspended tab, or any two overlapping
    // `switch_tab(id)` calls; nothing debounces either side) both used to
    // reach `attach_tab_webview` and both call `window.add_child` with the
    // *identical* webview label, leaving one webview silently orphaned:
    // untracked by `BrowserState`, never torn down by `close_tab` or
    // `suspend_tab_impl`, since those look the label up once. The second
    // caller now blocks here until the first has genuinely finished (not
    // merely been told to skip), so by the time either returns, the webview
    // is guaranteed to actually exist — which matters because `switch_tab`
    // proceeds to look it up immediately after this call returns.
    let lock = app.state::<BrowserState>().resume_lock(id);
    let _resume_guard = lock.lock().await;

    if !app.state::<BrowserState>().suspended.lock().contains(id) {
        // Either it was never suspended, or the caller we were waiting
        // behind already resumed it.
        return Ok(());
    }
    let existing = app
        .state::<BrowserState>()
        .tabs
        .lock()
        .iter()
        .find(|t| t.id == id)
        .cloned()
        .ok_or_else(|| "tab not found".to_string())?;

    // The tab in front of this one's window, if it is another: kept above
    // the rebuilt webview while that is created (see `attach_tab_webview`).
    let in_front = {
        let state = app.state::<BrowserState>();
        state
            .active_in(&state.window_of(id))
            .filter(|active| active != id)
    };
    let (webview, target_url, initial_title) = attach_tab_webview(
        app,
        id,
        Some(existing.url.clone()),
        existing.incognito,
        in_front.as_deref(),
    )
    .await?;
    let _ = webview.hide();

    {
        let state = app.state::<BrowserState>();
        let mut tabs = state.tabs.lock();
        match tabs.iter_mut().find(|t| t.id == id) {
            Some(tab) => {
                tab.url = target_url.clone();
                tab.title = initial_title.clone();
            }
            None => {
                drop(tabs);
                let _ = webview.close();
                app.state::<crate::plugins::bridge::ContentScriptNonces>()
                    .clear(id);
                return Ok(());
            }
        }
    }
    app.state::<BrowserState>().suspended.lock().remove(id);
    crate::browser_window::emit_to_tab_window(app, id, "tab-updated", json!({ "id": id, "url": target_url, "title": initial_title }),
    );
    crate::browser_window::emit_to_tab_window(app, id, "tab-resumed", json!({ "id": id }));
    Ok(())
}

/// Same-document navigations — History API `pushState`/`replaceState`, hash
/// changes, the way YouTube and most single-page apps switch "pages" — never
/// fire WebView2's `PageLoadEvent` (that's reserved for real full
/// navigations), so without this, the tab bar/address bar/history kept
/// showing whatever URL the page *first* loaded at (e.g. `youtube.com`)
/// forever, never picking up `/watch?v=...` or any other route the page
/// switched to client-side afterward.
#[cfg(windows)]
fn install_spa_navigation_tracking(
    webview2: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    app: AppHandle,
    tab_id: String,
    incognito: bool,
) {
    use webview2_com::take_pwstr;
    use webview2_com::{DocumentTitleChangedEventHandler, SourceChangedEventHandler};
    use windows::core::PWSTR;

    let app_for_source = app.clone();
    let tab_id_for_source = tab_id.clone();
    let source_handler = SourceChangedEventHandler::create(Box::new(move |sender, args| {
        let (Some(sender), Some(args)) = (sender, args) else {
            return Ok(());
        };
        let mut is_new_document = windows::core::BOOL(0);
        let _ = unsafe { args.IsNewDocument(&mut is_new_document) };
        if is_new_document.as_bool() {
            return Ok(());
        }

        let mut uri = PWSTR::null();
        let _ = unsafe { sender.Source(&mut uri) };
        let url = take_pwstr(uri);
        if url.is_empty() {
            return Ok(());
        }
        let internal = page_identity(&app_for_source, &url);
        let is_internal = internal.is_some();
        let (url, title) = match internal {
            Some((sentinel, page_title)) => (sentinel, page_title),
            None => {
                // The document is the same one, so is its title. This used to
                // put the bare hostname in its place on every same-document
                // move — a `#section` link, a pushState — and a page that
                // didn't then retitle itself kept "ru.wikipedia.org" as its
                // tab name (and history entry) for good.
                let mut title_pwstr = PWSTR::null();
                let _ = unsafe { sender.DocumentTitle(&mut title_pwstr) };
                let title = take_pwstr(title_pwstr);
                let title = if title.trim().is_empty() { hostname_or_url(&url) } else { title };
                (url, title)
            }
        };

        update_tab_record(&app_for_source, &tab_id_for_source, &url, Some(&title));
        crate::browser_window::emit_to_tab_window(&app_for_source, &tab_id_for_source, "tab-updated", json!({ "id": tab_id_for_source, "url": url.clone(), "title": title.clone() }),
        );
        if !incognito && !is_internal {
            app_for_source.state::<HistoryState>().record(url, title);
        }
        Ok(())
    }));
    let mut source_token = 0i64;
    let _ = unsafe { webview2.add_SourceChanged(&source_handler, &mut source_token) };

    // For the HistoryChanged handler below; the title handler takes the
    // originals.
    let app_for_history = app.clone();
    let tab_id_for_history = tab_id.clone();
    let app_for_favicon = app.clone();
    let tab_id_for_favicon = tab_id.clone();
    let title_handler = DocumentTitleChangedEventHandler::create(Box::new(move |sender, _| {
        let Some(sender) = sender else { return Ok(()) };

        let mut title_pwstr = PWSTR::null();
        let _ = unsafe { sender.DocumentTitle(&mut title_pwstr) };
        let title = take_pwstr(title_pwstr);
        let mut uri = PWSTR::null();
        let _ = unsafe { sender.Source(&mut uri) };
        let url = take_pwstr(uri);
        if title.is_empty() || url.is_empty() {
            return Ok(());
        }
        if is_blank_url(&url)
            && app
                .state::<BrowserState>()
                .error_urls
                .lock()
                .contains_key(&tab_id)
        {
            return Ok(());
        }
        if is_blank_url(&url)
            && app
                .state::<BrowserState>()
                .deferred_first_loads
                .lock()
                .contains(&tab_id)
        {
            return Ok(());
        }

        let internal = page_identity(&app, &url);
        let is_internal = internal.is_some();
        let (url, title) = match internal {
            Some((sentinel, page_title)) => (sentinel, page_title),
            None => (url, title),
        };

        update_tab_record(&app, &tab_id, &url, Some(&title));
        crate::browser_window::emit_to_tab_window(&app, &tab_id, "tab-updated", json!({ "id": tab_id, "url": url.clone(), "title": title.clone() }),
        );
        if !incognito && !is_internal {
            app.state::<HistoryState>().update_last_title(&url, title);
        }
        Ok(())
    }));
    let mut title_token = 0i64;
    let _ = unsafe { webview2.add_DocumentTitleChanged(&title_handler, &mut title_token) };

    // Whether Back and Forward have anywhere to go, so the toolbar can grey
    // them out — they were always lit, and a fresh tab's Back did nothing.
    let history_handler = webview2_com::HistoryChangedEventHandler::create(Box::new(move |sender, _| {
        let Some(sender) = sender else { return Ok(()) };
        let mut back = windows::core::BOOL(0);
        let mut forward = windows::core::BOOL(0);
        let _ = unsafe { sender.CanGoBack(&mut back) };
        let _ = unsafe { sender.CanGoForward(&mut forward) };
        crate::browser_window::emit_to_tab_window(&app_for_history, &tab_id_for_history, "tab-nav-state", json!({ "id": tab_id_for_history, "back": back.as_bool(), "forward": forward.as_bool() }),
        );
        Ok(())
    }));
    let mut history_token = 0i64;
    let _ = unsafe { webview2.add_HistoryChanged(&history_handler, &mut history_token) };

    // The icon the page itself declares (`<link rel="icon">`), which the tab
    // strip prefers over guessing `/favicon.ico` at the site's root: plenty
    // of sites keep theirs elsewhere, and their tabs showed a bare globe.
    // An empty address — a page with no icon of its own — is sent too, so the
    // previous page's icon doesn't linger.
    use windows::core::Interface;
    if let Ok(webview2_15) =
        webview2.cast::<webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_15>()
    {
        let app_for_icon = app_for_favicon;
        let tab_id_for_icon = tab_id_for_favicon;
        let favicon_handler = webview2_com::FaviconChangedEventHandler::create(Box::new(move |sender, _| {
            let Some(sender) = sender else { return Ok(()) };
            let Ok(sender) = sender.cast::<webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_15>() else {
                return Ok(());
            };
            let mut uri = PWSTR::null();
            let _ = unsafe { sender.FaviconUri(&mut uri) };
            let uri = take_pwstr(uri);
            // Only addresses the chrome can load as an image.
            let uri = if uri.starts_with("https://") || uri.starts_with("http://") { uri } else { String::new() };
            crate::browser_window::emit_to_tab_window(&app_for_icon, &tab_id_for_icon, "tab-favicon", json!({ "id": tab_id_for_icon, "url": uri }),
            );
            Ok(())
        }));
        let mut favicon_token = 0i64;
        let _ = unsafe { webview2_15.add_FaviconChanged(&favicon_handler, &mut favicon_token) };
    }
}

/// Async (unlike most non-webview-creating commands here) purely so it can
/// `.await` `resume_tab_impl` when switching to a suspended tab — everything
/// else about it is the same synchronous show/hide dance as before.
#[tauri::command]
pub async fn switch_tab(app: AppHandle, id: String) -> Result<(), String> {
    // Claim a ticket before doing anything else. `resume_tab_impl` below can
    // `.await`, and this whole command can otherwise overlap with another
    // `switch_tab` call the same way `set_content_overlay` documents its own
    // `seq` guard for — see `BrowserState::switch_tab_seq`'s doc comment.
    let my_seq = {
        let state = app.state::<BrowserState>();
        let mut seq = state.switch_tab_seq.lock();
        *seq += 1;
        *seq
    };

    // Waking a tab rebuilds its webview. The page being left stays on screen
    // meanwhile and until the woken one has painted — hiding it first left
    // the content area empty, which in a transparent window is the desktop
    // showing through. See `hide_once_covered`.
    let is_suspended = app.state::<BrowserState>().suspended.lock().contains(&id);
    let mut first_load = None;
    if is_suspended {
        first_load = Some(expect_first_load(&id));
        if let Err(e) = resume_tab_impl(&app, &id).await {
            FIRST_LOADS.lock().remove(&id);
            return Err(e);
        }
    }

    let state = app.state::<BrowserState>();
    // Everything below happens inside the window this tab lives in; the
    // other windows keep their own tab in front.
    let window = state.window_of(&id);

    let other_tab_holds_fullscreen = {
        let fullscreen_tab = state.fullscreen_tab_id.lock().clone();
        fullscreen_tab.is_some_and(|held| held != id && state.window_of(&held) == window)
    };
    if other_tab_holds_fullscreen {
        crate::fullscreen::release_window(&app);
    }

    let outgoing = state.active_in(&window);
    if let Some(outgoing) = outgoing.as_deref() {
        if outgoing != id {
            capture_tab_thumbnail(&app, outgoing);
        }
    }

    let targets: Vec<(String, String)> = {
        let tabs = state.tabs_in(&window);
        if !tabs.iter().any(|t| t.id == id) {
            return Err("tab not found".to_string());
        }
        tabs.iter()
            .map(|t| (t.id.clone(), t.webview_label()))
            .collect()
    };

    // Re-lock the same ticket counter and hold it for the rest of this
    // command. A later `switch_tab` call bumped it past `my_seq` while this
    // one was awaiting `resume_tab_impl` or the tabs lock above — applying
    // now would interleave with that call's own show/hide, so bail out
    // instead and let its result stand. Holding the lock (rather than just
    // checking it) through the apply below is what stops the opposite case
    // too: two calls that both got past this check racing each other's
    // show/hide — whichever's ticket is current gets to finish, uninterrupted,
    // before the other can even take the lock to check.
    let _seq_guard = state.switch_tab_seq.lock();
    if *_seq_guard != my_seq {
        return Ok(());
    }

    let in_split = !state.panes_in(&window).is_empty();
    let (content_w, content_h) = content_size(&app, &window).unwrap_or((0.0, 0.0));
    let (chrome_height, sidebar_inset) = current_metrics(&app, &window);
    // The tab in front stays up until the incoming one has repainted, and
    // goes then — see `hide_once_covered`. Hiding it in the same pass (this
    // used to walk the tabs in strip order, so a tab to the left was hidden
    // before the one to its right was shown) left a frame or more with no
    // page in the content area at all.
    let held = outgoing
        .filter(|held| *held != id && !in_split && !state.pip_windows.lock().contains_key(held));
    if let Some(wv) = app.get_webview(&tab_webview_label(&id)) {
        if !in_split {
            place_tab_in_content_area(
                &app,
                &id,
                content_w,
                content_h,
                chrome_height,
                sidebar_inset,
            );
        }
        best_effort(&format!("show tab {id}"), wv.show());
    }
    let mut pip_tab_covered = false;
    for (tab_id, label) in &targets {
        if *tab_id == id || held.as_deref() == Some(tab_id.as_str()) {
            continue;
        }
        if let Some(wv) = app.get_webview(label) {
            if state.pip_windows.lock().contains_key(tab_id) {
                pip_tab_covered = true;
            } else {
                best_effort(&format!("hide tab {tab_id}"), wv.hide());
            }
        }
    }
    if let Some(held) = held {
        // Nobody here waits for the tab to come to the front (only a new
        // blank tab announces itself at that moment, see `create_tab_in`).
        drop(hide_once_covered(&app, window.clone(), held, id.clone(), first_load));
    }

    if pip_tab_covered {
        if let Some(wv) = app.get_webview(&tab_webview_label(&id)) {
            raise_webview(&wv);
        }
        // The tab with the PiP video is left showing underneath, and a single
        // raise lost the race often enough (the incoming webview's `show()`
        // and its first paint land after it, and the PiP page can re-stack
        // itself) that the old page stayed in front and the click seemed to
        // do nothing. Raise again once things have settled, if this is still
        // the tab in front.
        let app_again = app.clone();
        let window_again = window.clone();
        let id_again = id.clone();
        tauri::async_runtime::spawn(async move {
            for delay_ms in [40u64, 120, 300] {
                tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
                let state = app_again.state::<BrowserState>();
                let _switching = state.switch_tab_seq.lock();
                if state.active_in(&window_again).as_deref() != Some(id_again.as_str())
                    || !state.panes_in(&window_again).is_empty()
                {
                    return;
                }
                raise_tab(&app_again, &id_again);
            }
        });
    }

    state.set_active_in(&window, Some(id.clone()));
    crate::throttle::release(&app, &id);
    state.activity.lock().entry(id).or_default().last_active = std::time::Instant::now();
    Ok(())
}

/// Async purely so closing the active tab can `.await` `resume_tab_impl`
/// when the next tab to activate happens to be suspended.
#[tauri::command]
///
/// `next` is the tab to show if this one was in front: the chrome's choice,
/// made against the strip as the person sees it (reordered, grouped). Without
/// one -- or with one that is gone -- it is this tab's neighbour here.
pub async fn close_tab(
    app: AppHandle,
    id: String,
    next: Option<String>,
) -> Result<CloseTabResult, String> {
    // Closed on the way out, not here: closing it first left the content
    // area empty — the desktop showing through the transparent window —
    // until the neighbour below was shown and had repainted.
    let _closing = CloseLater(app.get_webview(&tab_webview_label(&id)));
    FIRST_LOADS.lock().remove(&id);
    app.state::<Arc<AdblockEngine>>().forget_tab(&id);
    app.state::<crate::downloads::media::MediaSniffer>().clear(&id);
    {
        let state = app.state::<BrowserState>();
        state.activity.lock().remove(&id);
        state.tab_snapshots.lock().remove(&id);
        state.clear_snapshot_waiter(&id);
        state.zoom_factors.lock().remove(&id);
        state.content_overlay_seq.lock().remove(&id);
        state.content_overlay_issued.lock().remove(&id);
        state.muted_tabs.lock().remove(&id);
        state.throttle_levels.lock().remove(&id);
        state.navigation_timings.forget(&id);
        state.media_settings.lock().remove(&id);
        state.auto_reload.lock().remove(&id);
        state.page_feeds.lock().remove(&id);
        state.error_urls.lock().remove(&id);
        state.http_fallbacks.lock().remove(&id);
        state.script_opened_tabs.lock().remove(&id);
        state.deferred_first_loads.lock().remove(&id);
        app.state::<crate::thumbnails::CaptureGate>().forget(&id);
        let held_fullscreen = state.fullscreen_tab_id.lock().as_deref() == Some(id.as_str());
        if held_fullscreen {
            crate::fullscreen::release_window(&app);
        }
        close_pip_window_for_tab(&app, &id);
        super::insight::forget_tab(&app, &id);
        state.threat_warnings.lock().remove(&id);
        state.filter_block_pages.lock().remove(&id);
        // `resume_locks` promises to stay as big as the open tab set; nothing
        // took a closed tab's lock back out, so it grew with every tab ever
        // resumed. A resume still holding it keeps its own `Arc`.
        state.resume_locks.lock().remove(&id);
    }
    app.state::<crate::plugins::bridge::ContentScriptNonces>()
        .clear(&id);
    app.state::<BrowserState>()
        .app_nav_permits
        .lock()
        .remove(&id);
    crate::permissions::native::release_pending_for_tab(&app, &id);

    // The window it was in, read before its record goes: everything below
    // (the neighbour to show, whether this was the last tab) is about that
    // window alone.
    let window = app.state::<BrowserState>().window_of(&id);
    let position = app
        .state::<BrowserState>()
        .tabs_in(&window)
        .iter()
        .position(|t| t.id == id);
    let closed = {
        let state = app.state::<BrowserState>();
        let mut tabs = state.tabs.lock();
        state.suspended.lock().remove(&id);
        let closed = tabs.iter().find(|t| t.id == id).cloned();
        tabs.retain(|t| t.id != id);
        closed
    };
    app.state::<BrowserState>().tab_windows.lock().remove(&id);

    if let Some(closed) = &closed {
        if !closed.incognito {
            let state = app.state::<BrowserState>();
            let mut recently_closed = state.recently_closed.lock();
            recently_closed.push_back(closed.clone());
            const MAX_RECENTLY_CLOSED: usize = 25;
            while recently_closed.len() > MAX_RECENTLY_CLOSED {
                recently_closed.pop_front();
            }
            drop(recently_closed);
            let _ = app.emit("recently-closed-changed", ());
        }
    }

    // Counted here, under the same lock the removal took, and handed back to
    // the chrome: it used to work this out itself from inside a React state
    // updater, which React only runs on the spot when nothing else is queued.
    // Two closes landing together ("Close other tabs") got 0 for the second,
    // read it as "that was the last tab", and closed the whole window.
    let remaining = app.state::<BrowserState>().tabs_in(&window).len();
    if remaining == 0 {
        app.state::<BrowserState>().set_active_in(&window, None);
        // A window opened by dragging a tab out goes with its last tab, as
        // in every browser; only the first window has a setting for it.
        if window != crate::browser_window::MAIN {
            crate::browser_window::close(&app, &window);
            return Ok(CloseTabResult { next: None, remaining, closing_window: true });
        }
        // `Settings::close_window_on_last_tab`. This closed the window
        // unconditionally, so turning the setting off did nothing: the window
        // went anyway while the chrome was opening its replacement New Tab.
        let close_window = app
            .state::<SettingsState>()
            .settings
            .lock()
            .close_window_on_last_tab;
        // Not while other windows are open: closing the first one ends the
        // whole browser, and with it every tab in the others.
        let others_open = crate::browser_window::all(&app).len() > 1;
        let closing_window = close_window && !others_open;
        if closing_window {
            if let Some(window) = app.get_window(crate::browser_window::MAIN) {
                let _ = window.close();
            }
        }
        return Ok(CloseTabResult { next: None, remaining, closing_window });
    }

    let was_active =
        app.state::<BrowserState>().active_in(&window).as_deref() == Some(id.as_str());
    if !was_active {
        return Ok(CloseTabResult { next: None, remaining, closing_window: false });
    }

    // The tab beside the closed one, never simply the last: closing the
    // second of four tabs used to jump to the fourth, the far end of the
    // strip, instead of the one right next to it as every browser does.
    let new_active = {
        let state = app.state::<BrowserState>();
        let tabs = state.tabs_in(&window);
        next.as_deref()
            .and_then(|wanted| tabs.iter().find(|t| t.id == wanted))
            .or_else(|| position.and_then(|i| tabs.get(i).or_else(|| tabs.get(i.saturating_sub(1)))))
            .or_else(|| tabs.last())
            .cloned()
    };
    match &new_active {
        Some(tab) => {
            app.state::<BrowserState>()
                .set_active_in(&window, Some(tab.id.clone()));
            let is_suspended = app
                .state::<BrowserState>()
                .suspended
                .lock()
                .contains(&tab.id);
            if is_suspended {
                // The closed tab is already gone from the state by here, so
                // an error must not escape: the chrome would never hear the
                // close succeeded and keep a ghost tab that cannot be closed.
                if let Err(e) = resume_tab_impl(&app, &tab.id).await {
                    log::warn!("close_tab: could not resume {}: {e}", tab.id);
                }
            }
            // Sized before it is shown, as `switch_tab` does: a tab hidden
            // across a window resize still carries the bounds it had then, so
            // closing the front tab after resizing the window uncovered its
            // neighbour at the old size. Split view places its own panes.
            if app.state::<BrowserState>().panes_in(&window).is_empty() {
                place_tab_now(&app, &tab.id);
            }
            if let Some(wv) = app.get_webview(&tab.webview_label()) {
                let _ = wv.show();
            }
            // What `switch_tab` does for a tab coming to the front, which
            // this path skipped: a background tab held below full speed
            // stayed throttled after becoming the one on screen, until the
            // next sweep happened to notice.
            crate::throttle::release(&app, &tab.id);
            app.state::<BrowserState>()
                .activity
                .lock()
                .entry(tab.id.clone())
                .or_default()
                .last_active = std::time::Instant::now();
        }
        None => app.state::<BrowserState>().set_active_in(&window, None),
    }
    Ok(CloseTabResult { next: new_active, remaining, closing_window: false })
}

/// What `close_tab` hands back: the tab now in front, if the closed one was,
/// and how many tabs are left.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloseTabResult {
    next: Option<TabInfo>,
    /// Tabs left in the window the closed one was in.
    remaining: usize,
    /// Whether Rust is taking that window down because this was its last
    /// tab — the chrome then has nothing to replace it with.
    closing_window: bool,
}

/// Most-recently-closed first — matches the order a "Recently closed" menu
/// conventionally lists them in.
#[tauri::command]
pub fn list_recently_closed(app: AppHandle) -> Vec<TabInfo> {
    app.state::<BrowserState>()
        .recently_closed
        .lock()
        .iter()
        .rev()
        .cloned()
        .collect()
}

/// Pops the most-recently-closed tab and reopens it via `create_tab` — a
/// fresh tab (new id, new webview), not a resurrection of the old one, since
/// nothing about the closed tab's webview survives `close_tab`.
#[tauri::command]
pub async fn reopen_closed_tab(
    app: AppHandle,
    webview: tauri::Webview,
) -> Result<Option<TabInfo>, String> {
    let window = crate::browser_window::of_webview(&webview);
    let popped = app
        .state::<BrowserState>()
        .recently_closed
        .lock()
        .pop_back();
    let _ = app.emit("recently-closed-changed", ());
    match popped {
        Some(closed) => create_tab_in(app, &window, Some(closed.url), Some(false), None)
            .await
            .map(Some),
        None => Ok(None),
    }
}

#[tauri::command]
pub fn request_thumbnail(app: AppHandle, id: String) -> Result<(), String> {
    capture_tab_thumbnail(&app, &id);
    Ok(())
}

/// Native tab-content webviews are separate child windows that composite
/// *on top of* the chrome webview within their rectangle — so any chrome
/// overlay that needs to appear over the content area (a modal, a dialog)
/// is invisible there unless the tab webview is hidden first. Used by
/// SettingsPanel (and similar full-window overlays) around their open
/// state; harmless no-op if `id` isn't the currently-shown tab.
///
/// Showing is refused for a tab that is no longer in front of its window
/// (nor in one of its split panes). The chrome re-shows the active tab
/// whenever a tab preview opens or closes, and that request can be
/// overtaken by a `switch_tab` sent right after it: the two run on
/// different threads, so the stale "show" used to land after the switch
/// had hidden that tab and put the previous page back over the new one.
/// Checked under `switch_tab_seq`, the lock `switch_tab` applies its own
/// show/hide under, so neither can slip in between the other's check and
/// apply. Async so that lock is never waited on from the main thread.
#[tauri::command]
pub async fn set_webview_visible(app: AppHandle, id: String, visible: bool) -> Result<(), String> {
    if let Some(wv) = app.get_webview(&tab_webview_label(&id)) {
        if visible {
            let state = app.state::<BrowserState>();
            let _switching = state.switch_tab_seq.lock();
            let window = state.window_of(&id);
            let panes = state.panes_in(&window);
            let in_front = if panes.is_empty() {
                state.active_in(&window).as_deref() == Some(id.as_str())
            } else {
                panes.iter().any(|p| p.tab_id == id)
            };
            if !in_front {
                return Ok(());
            }
            if panes.is_empty() {
                place_tab_now(&app, &id);
            }
            let _ = wv.show();
        } else {
            let _ = wv.hide();
        }
    }
    Ok(())
}

/// A toolbar dropdown (an expanded tab preview) renders into `[left, right)
/// x [chrome_height, chrome_height + extra_top)` in window coordinates — a
/// small rect the tab's content webview, a native sibling window, otherwise
/// always covers.
///
/// The theme switcher and overflow menu used to share this same mechanism
/// but were moved to a dedicated always-on-top "overlay" webview instead
/// (see `show_overlay`/`hide_overlay`) — a genuinely separate native surface
/// that never needs any of the tricks below. This command remains for the
/// tab preview card, which still needs to render *through* the tab's own
/// content webview rather than in a fully separate window.
///
/// Approaches tried and reverted before landing on this one:
/// - Hiding the whole webview blanked out playing video/live content for as
///   long as the dropdown was open (reads as the browser losing the page).
/// - Raising the chrome webview's HWND above the content webview's (instead
///   of touching the content webview at all) blanked the *entire* page, not
///   just the dropdown's footprint — sibling child HWNDs on Windows don't
///   alpha-composite against each other the way the transparent top-level
///   window does against the desktop, so "on top" just meant fully opaque
///   there.
/// - Pushing the content webview down and shrinking it to match kept the
///   page alive and didn't blank anything, but visibly shifted the whole
///   page every time a dropdown opened/closed.
/// - Clipping a full-width strip off the content webview's top (instead of
///   just the dropdown's own rect) avoided both of those, but left a
///   full-width band of chrome's empty page background showing on either
///   side of the (usually much narrower) actual dropdown.
///
/// Instead, leave the content webview's position and size completely alone
/// (nothing shifts) and clip only the dropdown's own rect out of its
/// top-left corner with `SetWindowRgn`. The clipped rect stops being part of
/// the window's paintable/hit-testable surface, so the OS reveals whatever's
/// behind it there — the chrome webview, which was always positioned
/// underneath and already has the dropdown drawn on it, exactly matching
/// this rect. Pass `extra_top: 0.0` to remove the clip and restore the tab
/// to painting its full rectangle. Harmless no-op if `id` isn't the
/// currently-shown tab.
///
/// `seq` is a counter the frontend increments on every call. Tauri commands
/// run on a thread-pool with no ordering guarantee, so two calls fired close
/// together can be applied out of order — a stale, smaller rect landing
/// *after* the current, larger one would silently shrink the clipped notch.
/// Calls whose `seq` is older than the last one actually applied for this
/// tab are dropped instead.
#[tauri::command]
pub fn set_content_overlay(
    app: AppHandle,
    id: String,
    seq: u64,
    extra_top: f64,
    top: f64,
    left: f64,
    right: f64,
    radius: f64,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::{HWND, RECT};
        use windows::Win32::Graphics::Gdi::{
            CombineRgn, CreateRectRgn, CreateRoundRectRgn, DeleteObject, RedrawWindow,
            SetWindowRgn, RDW_ALLCHILDREN, RDW_INVALIDATE, RDW_UPDATENOW, RGN_DIFF,
        };
        use windows::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, HWND_TOP, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        };

        {
            let seqs = app.state::<BrowserState>();
            let applied = seqs.content_overlay_seq.lock();
            if let Some(&last) = applied.get(&id) {
                if seq < last {
                    return Ok(());
                }
            }
        }

        let window_label = app.state::<BrowserState>().window_of(&id);
        let (width, height) = content_size(&app, &window_label)?;
        let (chrome_height, sidebar_inset) = current_metrics(&app, &window_label);
        let window = app
            .get_window(&window_label)
            .ok_or_else(|| format!("window {window_label} not found"))?;
        let scale = window.scale_factor().map_err(|e| e.to_string())?;
        let top_hwnd_raw = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
        let extra_top = extra_top.max(0.0).min(height);
        // Repainting the whole content area synchronously on every change was
        // the stall while sweeping over tabs. With a notch, only the notch
        // needs the chrome beneath it redrawn (what it reveals of the page
        // repaints itself); removing one repaints everything, once.
        let redraw_rect = if extra_top > 0.0 && right > left {
            let y0 = if top > 0.0 { top } else { chrome_height };
            RECT {
                left: (left * scale).floor() as i32 - 2,
                top: (y0 * scale).floor() as i32 - 2,
                right: (right * scale).ceil() as i32 + 2,
                bottom: ((chrome_height + extra_top) * scale).ceil() as i32 + 2,
            }
        } else {
            RECT {
                left: (sidebar_inset * scale).round() as i32,
                top: (chrome_height * scale).round() as i32,
                right: ((sidebar_inset + width) * scale).round() as i32,
                bottom: ((chrome_height + height) * scale).round() as i32,
            }
        };

        // The tab in front, plus every other tab of the window: the notch is a
        // hole through the front tab, and whatever webview sits underneath it
        // (a tab kept shown for its video, one not yet hidden after a switch)
        // would show through the hole instead of the chrome. A hidden webview
        // is unaffected by its region.
        let mut targets = vec![id.clone()];
        {
            let state = app.state::<BrowserState>();
            for tab in state.tabs_in(&window_label).iter() {
                if tab.id != id {
                    targets.push(tab.id.to_string());
                }
            }
        }

        for target in targets {
            let Some(webview) = app.get_webview(&tab_webview_label(&target)) else {
                continue;
            };
            // The notch is cut in *this* webview's own coordinates. It used to
            // be computed against the whole content area, which is right for a
            // single tab but not in split view: a pane on the right or bottom
            // starts somewhere else, so its notch landed in the wrong place and
            // the preview hanging over it was painted over by the page.
            // Positions are relative to the main window's client area, like
            // the preview's own coordinates (chrome at the top, sidebar left).
            let (pos_x, pos_y, width_px, height_px) = match (webview.position(), webview.size()) {
                (Ok(p), Ok(s)) => (p.x, p.y, s.width as i32, s.height as i32),
                _ => (
                    (sidebar_inset * scale).round() as i32,
                    (chrome_height * scale).round() as i32,
                    (width * scale).round() as i32,
                    (height * scale).round() as i32,
                ),
            };
            let left_px = ((left * scale).round() as i32 - pos_x).clamp(0, width_px);
            let right_px = ((right * scale).round() as i32 - pos_x).clamp(0, width_px);
            let clip_top_px =
                (((chrome_height + extra_top) * scale).round() as i32 - pos_y).clamp(0, height_px);
            // Where the notch starts: the webview's top edge for a preview
            // hanging from the toolbar (`top` 0), or the preview's own top for
            // the vertical sidebar's, which sits part-way down the page.
            let notch_top_px = if top > 0.0 {
                ((top * scale).round() as i32 - pos_y).clamp(0, height_px)
            } else {
                0
            };
            let app_for_seq = app.clone();
            let id_for_seq = target.clone();
            {
                let state = app.state::<BrowserState>();
                let mut issued = state.content_overlay_issued.lock();
                let latest = issued.entry(target.clone()).or_insert(0);
                *latest = (*latest).max(seq);
            }
            let _ = webview.with_webview(move |platform_webview| unsafe {
                {
                    let state = app_for_seq.state::<BrowserState>();
                    // Superseded while it waited its turn on the UI thread.
                    if state
                        .content_overlay_issued
                        .lock()
                        .get(&id_for_seq)
                        .is_some_and(|&newest| newest > seq)
                    {
                        return;
                    }
                    let mut applied = state.content_overlay_seq.lock();
                    let last = applied.get(&id_for_seq).copied().unwrap_or(0);
                    if seq < last {
                        return;
                    }
                    applied.insert(id_for_seq.clone(), seq);
                }

                let mut hwnd = HWND::default();
                if platform_webview
                    .controller()
                    .ParentWindow(&mut hwnd)
                    .is_ok()
                {
                    if clip_top_px > notch_top_px && right_px > left_px {
                        let _ = SetWindowPos(
                            hwnd,
                            Some(HWND_TOP),
                            0,
                            0,
                            0,
                            0,
                            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                        );
                        let full = CreateRectRgn(0, 0, width_px, height_px);
                        // Cut to the panel's own shape: a rectangle shows the
                        // chrome's dark backing in the corners of a rounded
                        // card. For a preview hanging from the top edge
                        // (`top` 0) only the bottom corners are the card's, so
                        // the top ones are pushed out above the webview.
                        let r = (radius.max(0.0) * scale).round() as i32;
                        let notch = if r > 0 {
                            let y1 = if top > 0.0 { notch_top_px } else { -2 * r };
                            CreateRoundRectRgn(left_px, y1, right_px + 1, clip_top_px + 1, 2 * r, 2 * r)
                        } else {
                            CreateRectRgn(left_px, notch_top_px, right_px, clip_top_px)
                        };
                        let diff = CreateRectRgn(0, 0, 0, 0);
                        CombineRgn(Some(diff), Some(full), Some(notch), RGN_DIFF);
                        let _ = DeleteObject(full.into());
                        let _ = DeleteObject(notch.into());
                        SetWindowRgn(hwnd, Some(diff), true);
                    } else {
                        SetWindowRgn(hwnd, None, true);
                    }

                    let top_hwnd = HWND(top_hwnd_raw as *mut _);
                    let _ = RedrawWindow(
                        Some(top_hwnd),
                        Some(&redraw_rect),
                        None,
                        RDW_INVALIDATE | RDW_ALLCHILDREN | RDW_UPDATENOW,
                    );
                }
            });
        }
    }
    Ok(())
}

/// Creates the always-on-top "overlay" webview used by `show_overlay`, a
/// genuinely separate native surface (not the content-webview-clipping trick
/// `set_content_overlay` above uses for the tab preview) that toolbar
/// dropdowns like the theme switcher and overflow menu render into. Starts
/// hidden at zero size; `show_overlay` positions, sizes, and reveals it.
/// Called once from `lib.rs`'s `setup()`.
pub fn ensure_overlay_webview(app: &AppHandle, window_label: &str) -> Result<(), String> {
    let label = crate::browser_window::overlay_label(window_label);
    if app.get_webview(&label).is_some() {
        return Ok(());
    }
    let window = app
        .get_window(window_label)
        .ok_or_else(|| format!("window {window_label} not found"))?;
    let mut builder = WebviewBuilder::new(&label, WebviewUrl::App(PathBuf::from("overlay.html")))
        .additional_browser_args(crate::state::browser_state::session_browser_args())
        .transparent(true);
    // The profile's folder, like every tab: one set of engine processes.
    if let Some(dir) = app.try_state::<crate::profiles::storage::ProfileWebviewDir>() {
        builder = builder.data_directory(dir.0.clone());
    }
    let overlay = window
        .add_child(
            builder,
            LogicalPosition::new(0.0, 0.0),
            LogicalSize::new(1.0, 1.0),
        )
        .map_err(|e| e.to_string())?;
    #[cfg(windows)]
    crate::shortcuts::disable_browser_keys(&overlay);
    overlay.hide().map_err(|e| e.to_string())?;
    Ok(())
}

/// The page this launch was asked to open, if any — consumed, so a later
/// caller (a reload of the chrome, a second window) does not reopen it.
///
/// Answered `None` for an ordinary launch, which is the common case: the
/// frontend then falls back to whatever the startup settings say.
#[tauri::command]
pub fn take_launch_url(app: AppHandle) -> Option<String> {
    app.state::<BrowserState>().launch_url.lock().take()
}

/// Positions, sizes, and reveals the overlay webview to show `kind`'s
/// content — `left`/`top`/`width`/`height` are logical window coordinates,
/// computed by the caller (e.g. right-aligned under a toolbar button, as the
/// old CSS dropdown was). Raises it to the top of the z-order every call,
/// since being a genuinely separate native window means it can only ever
/// occlude its own small rect — unlike the chrome-on-top experiment this
/// replaced (see `set_content_overlay`'s doc comment), there's no risk of it
/// blanking the whole page, so there's no need for the clipping tricks that
/// command still uses for the tab preview. Broadcasts `overlay-opened` with
/// `kind` so both the overlay webview (to render the right content) and the
/// main chrome (to keep each trigger's own open/closed indicator in sync)
/// pick it up.
#[tauri::command]
pub fn show_overlay(
    app: AppHandle,
    webview: tauri::Webview,
    kind: String,
    left: f64,
    top: f64,
    width: f64,
    height: f64,
    payload: Option<serde_json::Value>,
) -> Result<(), String> {
    let window = crate::browser_window::of_webview(&webview);
    let overlay = app
        .get_webview(&crate::browser_window::overlay_label(&window))
        .ok_or("overlay webview not found")?;
    overlay
        .set_position(LogicalPosition::new(left, top))
        .map_err(|e| e.to_string())?;
    overlay
        .set_size(LogicalSize::new(width, height))
        .map_err(|e| e.to_string())?;
    overlay.show().map_err(|e| e.to_string())?;
    OPEN_OVERLAY_KIND.lock().insert(window.clone(), kind.clone());

    #[cfg(windows)]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, HWND_TOP, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        };
        let _ = overlay.with_webview(|platform_webview| unsafe {
            let mut hwnd = HWND::default();
            if platform_webview
                .controller()
                .ParentWindow(&mut hwnd)
                .is_ok()
            {
                let _ = SetWindowPos(
                    hwnd,
                    Some(HWND_TOP),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
            }
        });
    }

    crate::browser_window::emit_to_window_and_overlay(
        &app,
        &window,
        "overlay-opened",
        json!({ "kind": kind, "payload": payload }),
    );
    Ok(())
}

/// Changes the open overlay's height, leaving its position alone.
///
/// The overlay is a real OS-level webview whose size is fixed by whoever
/// opened it, and a panel cannot grow past it — content that does not fit is
/// simply clipped, or scrolls inside a window too short to be useful. That is
/// fine for a list whose length is known up front, but not for a panel with
/// expandable rows: the media panel's speed and volume controls were opening
/// into a window sized for the collapsed list, leaving them half-visible
/// behind a scrollbar.
///
/// No reposition: these panels hang below their trigger and grow downward, so
/// the anchor must not move while the user is interacting with what is inside.
/// The caller passes its own width back rather than this reading the current
/// size, because the stored size is physical and converting it would mean
/// round-tripping through the scale factor to end up at the number the caller
/// already had.
///
/// `grow_left`: widen toward the left rather than the right. A menu hanging
/// under a button near the window's right edge (the "More" menu, the split
/// view picker) is right-aligned to it; growing to the right to fit longer
/// labels would push it off the browser, so its right edge stays put and the
/// left edge moves instead.
#[tauri::command]
pub fn resize_overlay(
    app: AppHandle,
    webview: tauri::Webview,
    width: f64,
    height: f64,
    grow_left: Option<bool>,
    top: Option<f64>,
) -> Result<(), String> {
    let window_label = crate::browser_window::of_webview(&webview);
    let overlay = app
        .get_webview(&crate::browser_window::overlay_label(&window_label))
        .ok_or("overlay webview not found")?;
    let window = app
        .get_window(&window_label)
        .ok_or_else(|| format!("window {window_label} not found"))?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let position = overlay
        .position()
        .map_err(|e| e.to_string())?
        .to_logical::<f64>(scale);
    let current_size = overlay
        .size()
        .map_err(|e| e.to_string())?
        .to_logical::<f64>(scale);
    // A width of 0 means "as wide as it is now": for a caller that only has a
    // height to correct and must not undo a widening done meanwhile (the More
    // menu's height reply raced the fit to its labels and put the window back
    // to its first width, which moved it away from its button).
    let width = if width <= 0.0 { current_size.width } else { width };
    let mut left = position.x;
    if grow_left.unwrap_or(false) {
        left = (position.x + current_size.width - width).max(8.0);
    }
    // A panel that grows past the bottom of the window is cut off there (the
    // overlay is a child of it), so it moves up by however much it would
    // overhang instead — the tab menu growing to fit its Russian labels, or
    // its "Reload automatically" list, opened from low in the vertical list.
    // `top` lets the caller say where the panel belongs for its real height (a
    // menu placed from an estimate would otherwise keep that estimate's spot).
    let mut new_top = top.unwrap_or(position.y);
    if let Ok(inner) = window.inner_size() {
        let window_height = inner.to_logical::<f64>(scale).height;
        if new_top + height > window_height - 8.0 {
            new_top = (window_height - height - 8.0).max(8.0);
        }
    }
    if left != position.x || new_top != position.y {
        overlay
            .set_position(LogicalPosition::new(left, new_top))
            .map_err(|e| e.to_string())?;
    }
    overlay
        .set_size(LogicalSize::new(width, height))
        .map_err(|e| e.to_string())
}

/// Hides the overlay webview and broadcasts `overlay-closed` so the main
/// chrome resets whichever trigger's open/closed indicator was showing it —
/// regardless of *why* it closed (an option was picked inside it, a trigger
/// was clicked again, a click landed elsewhere in chrome), this is the one
/// place that actually does it, so every caller can just call this instead
/// of separately tracking "am I the one that's open".
#[tauri::command]
pub fn hide_overlay(app: AppHandle, webview: tauri::Webview) -> Result<(), String> {
    hide_overlay_in(&app, &crate::browser_window::of_webview(&webview));
    Ok(())
}

/// `hide_overlay` for one browser window, for callers that are not its
/// chrome or overlay.
pub fn hide_overlay_in(app: &AppHandle, window: &str) {
    if let Some(overlay) = app.get_webview(&crate::browser_window::overlay_label(window)) {
        let _ = overlay.hide();
    }
    OPEN_OVERLAY_KIND.lock().remove(window);
    crate::browser_window::emit_to_window_and_overlay(app, window, "overlay-closed", ());
}

/// Every `browser://` page this build has.
const INTERNAL_PAGES: &[&str] = &[
    NEW_TAB_URL,
    HISTORY_URL,
    BOOKMARKS_URL,
    DOWNLOADS_URL,
    PLUGINS_URL,
    ADBLOCK_STATS_URL,
    SCREENSHOT_URL,
    PERMISSIONS_URL,
    SAVED_ARTICLES_URL,
    SETTINGS_URL,
    HIDDEN_URL,
];

/// A `browser://` address this build has no page for becomes the New Tab
/// page; anything else passes through untouched.
///
/// Before, a mistyped internal address (`browser://site-permissions`, say)
/// fell through to the web branch and was handed to WebView2 as an ordinary
/// URL. WebView2 has no such scheme, so the tab sat on a blank `about:blank`
/// with a "?" icon and no hint of what went wrong — and the error page never
/// appears for it, because that only handles http(s) failures.
fn resolve_internal_page(url: &str) -> String {
    let is_internal = url.get(..10).is_some_and(|p| p.eq_ignore_ascii_case("browser://"));
    // The built-in stashes page is the "tab-stashes" plugin now. An old
    // session, bookmark or typed address still lands on it.
    if is_internal && url.eq_ignore_ascii_case("browser://stashes") {
        return "browser://plugin/tab-stashes".to_string();
    }
    if is_internal && plugin_id_of_sentinel(url).is_some() {
        return url.to_string();
    }
    if is_internal && !INTERNAL_PAGES.contains(&url) {
        log::info!("no internal page {url}; opening the New Tab page instead");
        return NEW_TAB_URL.to_string();
    }
    url.to_string()
}

/// Which panel the overlay webview is showing, or `None` while it is hidden.
/// Keyed by browser window: each has its own overlay.
static OPEN_OVERLAY_KIND: std::sync::LazyLock<parking_lot::Mutex<std::collections::HashMap<String, String>>> =
    std::sync::LazyLock::new(Default::default);

/// Whether a click on the page should close a panel of this kind.
///
/// The find bar stays, as it does in every browser: clicking into the page
/// to read a match is part of searching it. So does a permission prompt —
/// hiding it answers nothing, and the request would sit unanswered until the
/// backend's abandonment sweep denied it.
fn dismissed_by_page_click(kind: &str) -> bool {
    !matches!(kind, "find" | "permission-prompt")
}

/// Closes the open dropdown when the user clicks into a tab's page.
///
/// Every trigger closes its panel on a click elsewhere in the chrome, but the
/// page is a separate native window: a click there never reaches the chrome
/// document, so the QR code, "More" menu, theme and profile menus and the
/// rest stayed hanging over the page until their own button was clicked
/// again. A click in the page moves keyboard focus into that tab's webview,
/// which is the one signal that reliably says so.
///
/// Hidden from a spawned task rather than inside the COM callback: hiding a
/// webview from within another webview's focus notification re-enters
/// WebView2 while it is still dispatching.
#[cfg(windows)]
fn install_overlay_dismiss_on_page_focus(
    controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    app: AppHandle,
    tab_id: String,
) {
    use webview2_com::FocusChangedEventHandler;
    let handler = FocusChangedEventHandler::create(Box::new(move |_sender, _args| {
        let window = crate::browser_window::of_tab(&app, &tab_id);
        let dismiss = OPEN_OVERLAY_KIND
            .lock()
            .get(&window)
            .is_some_and(|kind| dismissed_by_page_click(kind));
        if dismiss {
            log::info!("tab {tab_id}: took focus, closing the open menu");
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                hide_overlay_in(&app, &window);
            });
        }
        Ok(())
    }));
    let mut token = 0i64;
    let _ = unsafe { controller.add_GotFocus(&handler, &mut token) };
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fresh tab's first page can finish loading before anything waits on
    /// it (the new-tab page loads in tens of milliseconds); that load must
    /// still release the tab it replaced right away, not after the timeout.
    #[tokio::test]
    async fn a_first_load_that_beats_its_waiter_is_not_lost() {
        let notify = expect_first_load("first-load-test-a");
        first_load_done("first-load-test-a");
        tokio::time::timeout(std::time::Duration::from_millis(100), notify.notified())
            .await
            .expect("the early load was lost");
        assert!(!FIRST_LOADS.lock().contains_key("first-load-test-a"));
    }

    #[tokio::test]
    async fn a_first_load_wakes_a_waiter() {
        let notify = expect_first_load("first-load-test-b");
        let waiter = tokio::spawn(async move { notify.notified().await });
        tokio::task::yield_now().await;
        first_load_done("first-load-test-b");
        tokio::time::timeout(std::time::Duration::from_millis(100), waiter)
            .await
            .expect("the waiter was not woken")
            .unwrap();
    }

    #[test]
    fn a_tab_returns_to_app_pages_it_showed_but_a_site_cannot_pick_one() {
        let url = |s: &str| tauri::Url::parse(s).unwrap();
        let newtab = url("http://tauri.localhost/newtab.html");
        let settings = url("http://tauri.localhost/settings.html");
        let site = url("https://example.com/");

        // Built on New Tab, then a site, then Back: allowed.
        let guard = AppNavGuard::default();
        assert!(guard.allow(&newtab, true, || false), "the page it was built with");
        assert!(guard.allow(&site, false, || false));
        assert!(guard.allow(&newtab, true, || false), "Back to New Tab");
        assert!(guard.allow(&url("http://tauri.localhost/newtab.html#x"), true, || false));
        assert!(!guard.allow(&settings, true, || false), "never shown, not announced");
        assert!(guard.allow(&settings, true, || true), "announced by the browser");
        assert!(guard.allow(&settings, true, || false), "Reload on it afterwards");

        // Built straight onto a site: its first move onto the app origin is
        // not the webview's first navigation.
        let guard = AppNavGuard::default();
        assert!(guard.allow(&site, false, || false));
        assert!(!guard.allow(&settings, true, || false));
    }

    #[test]
    fn an_unknown_internal_page_opens_the_new_tab_page() {
        assert_eq!(resolve_internal_page("browser://site-permissions"), NEW_TAB_URL);
        assert_eq!(resolve_internal_page("BROWSER://nope"), NEW_TAB_URL);
        assert_eq!(resolve_internal_page(SETTINGS_URL), SETTINGS_URL);
        assert_eq!(resolve_internal_page("https://example.com"), "https://example.com");
        assert_eq!(resolve_internal_page("about:blank"), "about:blank");
    }

    /// Menus close on a click into the page; the find bar and a pending
    /// permission question must survive it.
    #[test]
    fn a_page_click_closes_menus_but_not_find_or_permission_prompts() {
        for kind in ["qr", "overflow", "theme", "profiles", "translate", "tab-context"] {
            assert!(dismissed_by_page_click(kind), "{kind} should close");
        }
        assert!(!dismissed_by_page_click("find"));
        assert!(!dismissed_by_page_click("permission-prompt"));
    }

    #[test]
    fn recognises_its_own_pages_in_every_build_shape() {
        assert!(is_new_tab_url("http://tauri.localhost/newtab.html"));
        assert!(is_new_tab_url("tauri://localhost/newtab.html"));
        assert!(is_new_tab_url("http://localhost:1420/newtab.html"));
        assert!(is_new_tab_url(
            "http://tauri.localhost/newtab.html?incognito=1"
        ));
        assert!(is_history_url("http://tauri.localhost/history.html"));
        assert!(is_saved_articles_url(
            "tauri://localhost/saved-articles.html"
        ));
        assert!(is_settings_url("http://tauri.localhost/settings.html"));
    }

    /// The built-in stashes page became a plugin; an old session, bookmark or
    /// typed `browser://stashes` has to land on it rather than on New Tab.
    #[test]
    fn the_old_stashes_address_opens_the_plugin() {
        assert_eq!(resolve_internal_page("browser://stashes"), "browser://plugin/tab-stashes");
        assert_eq!(resolve_internal_page("Browser://Stashes"), "browser://plugin/tab-stashes");
    }

    /// The impersonation the origin check exists for: a remote page served
    /// at an internal page's path used to take over its whole identity —
    /// blanked address bar, fixed title, and no history entry.
    #[test]
    fn a_remote_page_cannot_impersonate_an_internal_page() {
        for url in [
            "https://evil.test/newtab.html",
            "https://evil.test/assets/newtab.html",
            "https://evil.test/?x=/newtab.html",
            "https://evil.test/#/newtab.html",
            "https://tauri.localhost.evil.test/newtab.html",
        ] {
            assert!(!is_new_tab_url(url), "{url} passed as the New Tab page");
        }
        assert!(!is_history_url("https://evil.test/history.html"));
        assert!(!is_permissions_url("https://evil.test/permissions.html"));
        assert!(!is_settings_url("https://evil.test/settings.html"));
    }

    /// A plugin's hidden background webview loads the same asset with a
    /// `?bg=<id>` query and must never be mistaken for a user-visible tab.
    #[test]
    fn plugin_background_webviews_are_not_the_plugins_page() {
        assert!(is_plugins_url("http://tauri.localhost/plugins.html"));
        assert!(!is_plugins_url(
            "http://tauri.localhost/plugins.html?bg=my-plugin"
        ));
    }

    /// The fragment a Settings section navigation appends is exactly what
    /// used to leak `http://tauri.localhost/settings.html#search` into the
    /// address bar, so it is the case worth pinning: internal pages resolve
    /// to their sentinel whatever they append to their own URL, and real web
    /// content never does.
    #[test]
    fn internal_pages_resolve_to_their_sentinel() {
        assert_eq!(
            internal_page_identity("http://tauri.localhost/settings.html#search"),
            Some((SETTINGS_URL, "Settings"))
        );
        assert_eq!(
            internal_page_identity("http://tauri.localhost/newtab.html?incognito=1"),
            Some((NEW_TAB_URL, "New Tab"))
        );
        assert_eq!(
            internal_page_identity("http://localhost:1420/history.html"),
            Some((HISTORY_URL, "History"))
        );
        assert_eq!(internal_page_identity("https://example.com/"), None);
    }

    /// A plugin's page is named by the shell's own address, on the app's own
    /// host, and by nothing else.
    #[test]
    fn a_plugin_page_is_recognised_by_host_path_and_id() {
        assert_eq!(
            plugin_id_of_page_url("http://tauri.localhost/plugin-page.html?id=stashes"),
            Some("stashes".to_string())
        );
        for bad in [
            "https://evil.test/plugin-page.html?id=stashes",
            "http://tauri.localhost/plugin-page.html",
            "http://tauri.localhost/plugin-page.html?id=../x",
            "http://tauri.localhost/plugin-page.html?id=a%2Fb",
            "http://tauri.localhost/plugins.html?id=stashes",
            "http://drift-plugin.localhost/plugin-page.html?id=stashes",
        ] {
            assert_eq!(plugin_id_of_page_url(bad), None, "{bad} was taken for a plugin page");
        }
    }

    #[test]
    fn a_plugin_sentinel_needs_a_usable_id() {
        assert_eq!(plugin_id_of_sentinel("browser://plugin/stashes"), Some("stashes"));
        for bad in [
            "browser://plugin/",
            "browser://plugin/../x",
            "browser://plugin/a/b",
            "browser://plugin/a b",
            "browser://plugins",
        ] {
            assert_eq!(plugin_id_of_sentinel(bad), None, "{bad}");
        }
        assert_eq!(
            resolve_internal_page("browser://plugin/stashes"),
            "browser://plugin/stashes"
        );
        assert_eq!(resolve_internal_page("browser://plugin/a/b"), NEW_TAB_URL);
        assert_eq!(
            internal_page_identity("https://evil.test/settings.html"),
            None
        );
    }
}

/// Reloads a tab on a timer, or stops doing so when `interval_seconds` is
/// `None` or zero.
///
/// Kept in `BrowserState` rather than on disk, and deliberately: an
/// auto-reloading tab is a thing someone set up for the afternoon — a build
/// they are watching, a queue, a page that only updates on refresh — not a
/// preference that should still be firing next week after a restart they
/// have forgotten about.
#[tauri::command]
pub fn set_tab_auto_reload(
    app: AppHandle,
    id: String,
    interval_seconds: Option<u32>,
) -> Result<(), String> {
    let state = app.state::<BrowserState>();
    let mut reloads = state.auto_reload.lock();
    match interval_seconds.filter(|s| *s > 0) {
        Some(interval_seconds) => {
            reloads.insert(
                id,
                crate::state::browser_state::AutoReload {
                    interval_seconds,
                    last_reload_ms: now_ms(),
                },
            );
        }
        None => {
            reloads.remove(&id);
        }
    }
    Ok(())
}

/// The interval a tab is reloading on, or `None`. Read by the tab's context
/// menu so the current choice can be shown as chosen.
#[tauri::command]
pub fn get_tab_auto_reload(app: AppHandle, id: String) -> Option<u32> {
    app.state::<BrowserState>()
        .auto_reload
        .lock()
        .get(&id)
        .map(|r| r.interval_seconds)
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Reloads whichever tabs are due. Driven by the ticker in `lib.rs`.
///
/// Skips the *active* tab only if the person is likely mid-interaction? No —
/// deliberately not: someone watching a build log has that tab in front of
/// them, and a reloader that refused to run while they looked at it would be
/// useless. What it does skip is a suspended tab, which has no webview to
/// reload and whose timer would otherwise fire uselessly forever; it resumes
/// on its own timer once switched to.
pub fn run_auto_reload_sweep(app: &AppHandle) {
    let now = now_ms();
    let due: Vec<String> = {
        let state = app.state::<BrowserState>();
        let suspended = state.suspended.lock();
        let mut reloads = state.auto_reload.lock();
        let due: Vec<String> = reloads
            .iter()
            .filter(|(id, reload)| {
                !suspended.contains(*id)
                    && now - reload.last_reload_ms >= (reload.interval_seconds as i64) * 1000
            })
            .map(|(id, _)| id.clone())
            .collect();
        for id in &due {
            if let Some(reload) = reloads.get_mut(id) {
                reload.last_reload_ms = now;
            }
        }
        due
    };

    for id in due {
        if app.get_webview(&tab_webview_label(&id)).is_some() {
            best_effort(
                &format!("auto-reload tab {id}"),
                super::navigation::reload(app.clone(), id.clone()),
            );
        } else {
            app.state::<BrowserState>().auto_reload.lock().remove(&id);
        }
    }
}
