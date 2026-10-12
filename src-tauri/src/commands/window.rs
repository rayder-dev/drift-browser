//! Window-level commands: remembering where the window was.
//!
//! The "you have several tabs open" guard used to live here too, as a
//! native message box. It is now the browser's own dialog
//! (`components/SessionRestore/CloseWindowPrompt.tsx`), which means it
//! follows the theme and behaves like every other dialog in the app; the
//! close handler in `TabSystemContext.tsx` waits on it directly.

use tauri::{AppHandle, Manager};

use crate::settings::storage::{SettingsState, WindowGeometry};

/// The title bar's minimise button. The window shrinks into its taskbar button
/// (see `genie`) when that effect is on, and minimises the ordinary way when it
/// is not.
#[tauri::command]
pub fn minimize_window(window: tauri::Window) {
    crate::genie::minimize(&window);
}

/// Records the window's current position/size so the next launch can come
/// back to it (`Settings::restore_window_geometry`).
///
/// Called from the close handler rather than from a resize/move event: this
/// only needs the final state, and writing settings on every pixel of a
/// window drag would be a lot of churn for a value nothing reads until the
/// next launch. Deliberately does *not* broadcast `settings-changed` — the
/// window is on its way out, and nothing on screen should re-render for it.
#[tauri::command]
pub fn save_window_geometry(app: AppHandle) -> Result<(), String> {
    let window = app.get_window("main").ok_or("main window not found")?;
    let settings_state = app.state::<SettingsState>();

    if !settings_state.settings.lock().restore_window_geometry {
        return Ok(());
    }

    if window.is_minimized().unwrap_or(false) {
        return Ok(());
    }

    let maximized = window.is_maximized().unwrap_or(false);
    let geometry = if maximized {
        let previous = settings_state.settings.lock().window_geometry;
        previous.map(|g| WindowGeometry {
            maximized: true,
            ..g
        })
    } else {
        let position = window.outer_position().map_err(|e| e.to_string())?;
        let size = window.outer_size().map_err(|e| e.to_string())?;
        Some(WindowGeometry {
            x: position.x,
            y: position.y,
            width: size.width,
            height: size.height,
            maximized: false,
        })
    };

    let Some(geometry) = geometry else {
        return Ok(());
    };
    let mut settings = settings_state.settings.lock();
    settings.window_geometry = Some(geometry);
    settings_state.save(&settings);
    Ok(())
}

/// Applies a remembered geometry at launch. Best-effort: a window that can't
/// be placed (a monitor that has since been unplugged, say) simply opens
/// where it would have anyway.
pub fn restore_geometry(app: &AppHandle) {
    let (enabled, geometry) = {
        let settings = app.state::<SettingsState>();
        let settings = settings.settings.lock();
        (settings.restore_window_geometry, settings.window_geometry)
    };
    let (Some(window), true, Some(geometry)) = (app.get_window("main"), enabled, geometry) else {
        return;
    };

    let monitors: Vec<(i32, i32, i32, i32)> = window
        .available_monitors()
        .map(|list| {
            list.iter()
                .map(|m| {
                    let p = m.position();
                    let s = m.size();
                    (p.x, p.y, s.width as i32, s.height as i32)
                })
                .collect()
        })
        .unwrap_or_default();
    if !geometry_is_usable(&geometry, &monitors) {
        log::warn!(
            "ignoring an unusable saved window geometry ({}x{} at {},{})",
            geometry.width,
            geometry.height,
            geometry.x,
            geometry.y
        );
        return;
    }

    if geometry.width > 0 && geometry.height > 0 {
        let _ = window.set_size(tauri::PhysicalSize::new(geometry.width, geometry.height));
        let _ = window.set_position(tauri::PhysicalPosition::new(geometry.x, geometry.y));
    }
    reveal::want_maximized(geometry.maximized);
}

/// Putting the window on screen, once, when there is something in it.
///
/// The window is created with `"visible": false` because it used to be
/// created visible at the config's 1200x800 and then resized: setup() loads
/// a dozen stores, starts the plugin background pages and builds the overlay
/// webview before `restore_geometry` runs, so an empty transparent rectangle
/// sat on screen for all of it and then animated out to full screen. That
/// zoom is the OS animating a maximise of an already-visible window, and the
/// only way not to see it is for the window's *first* appearance to already
/// be the right size.
pub mod reveal {
    use std::sync::atomic::{AtomicBool, Ordering};

    static DONE: AtomicBool = AtomicBool::new(false);
    static MAXIMIZED: AtomicBool = AtomicBool::new(false);

    pub fn want_maximized(yes: bool) {
        MAXIMIZED.store(yes, Ordering::SeqCst);
    }

    pub fn wanted_maximized() -> bool {
        MAXIMIZED.load(Ordering::SeqCst)
    }

    /// True for the first caller only — the chrome and the safety timer race
    /// each other by design, and whichever gets there first does the work.
    pub fn claim() -> bool {
        !DONE.swap(true, Ordering::SeqCst)
    }
}

/// Shows the main window, at its final size, with the chrome already painted
/// into it. Idempotent.
pub fn reveal_main_window(app: &AppHandle) {
    if !reveal::claim() {
        return;
    }
    let Some(window) = app.get_window("main") else {
        return;
    };

    if reveal::wanted_maximized() {
        let _ = window.maximize();
    }
    let _ = window.show();
    let _ = window.set_focus();

    log::info!(
        "startup: window shown at {}ms (maximized: {})",
        crate::since_start_ms(),
        reveal::wanted_maximized()
    );

    let overlay_app = app.clone();
    tauri::async_runtime::spawn(async move {
        match crate::commands::tabs::ensure_overlay_webview(&overlay_app, crate::browser_window::MAIN) {
            Ok(()) => log::info!(
                "startup: overlay webview ready at {}ms",
                crate::since_start_ms()
            ),
            Err(e) => log::error!("could not create the overlay webview: {e}"),
        }
    });
}

/// Called by the chrome once React has painted its first frame.
#[tauri::command]
pub fn chrome_ready(app: AppHandle) {
    reveal_main_window(&app);
}

/// Whether a stored geometry is worth applying: big enough to be a window,
/// and overlapping some monitor by enough to be grabbable.
///
/// Pure and separated from the Tauri types purely so it can be tested — the
/// case it exists for (a rect saved while minimized) is not something a test
/// can reproduce through a real window.
fn geometry_is_usable(geometry: &WindowGeometry, monitors: &[(i32, i32, i32, i32)]) -> bool {
    /// Smallest window worth restoring; below this something has gone wrong.
    const MIN_SIDE: u32 = 200;
    /// How much of the window must land on a monitor to count as reachable —
    /// roughly a titlebar's worth to drag it back by.
    const MIN_VISIBLE_W: i32 = 200;
    const MIN_VISIBLE_H: i32 = 80;

    if geometry.width < MIN_SIDE || geometry.height < MIN_SIDE {
        return false;
    }
    if monitors.is_empty() {
        return true;
    }
    let (wx0, wy0) = (geometry.x, geometry.y);
    let (wx1, wy1) = (
        geometry.x + geometry.width as i32,
        geometry.y + geometry.height as i32,
    );
    monitors.iter().any(|(mx, my, mw, mh)| {
        let overlap_w = (wx1.min(mx + mw) - wx0.max(*mx)).max(0);
        let overlap_h = (wy1.min(my + mh) - wy0.max(*my)).max(0);
        overlap_w >= MIN_VISIBLE_W && overlap_h >= MIN_VISIBLE_H
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn geometry(x: i32, y: i32, width: u32, height: u32) -> WindowGeometry {
        WindowGeometry {
            x,
            y,
            width,
            height,
            maximized: false,
        }
    }

    const SCREEN: &[(i32, i32, i32, i32)] = &[(0, 0, 1920, 1080)];

    #[test]
    fn an_ordinary_window_is_restored() {
        assert!(geometry_is_usable(&geometry(100, 100, 1200, 800), SCREEN));
    }

    /// The actual failure this guard exists for: Windows parks a minimized
    /// window at (-32000, -32000) with a stub size, and restoring that left
    /// the browser running with no visible window.
    #[test]
    fn a_minimized_windows_rect_is_rejected() {
        assert!(!geometry_is_usable(
            &geometry(-32000, -32000, 240, 73),
            SCREEN
        ));
    }

    #[test]
    fn a_window_on_a_monitor_that_is_gone_is_rejected() {
        assert!(!geometry_is_usable(&geometry(3000, 200, 1200, 800), SCREEN));
    }

    /// Hanging off an edge is normal and must still be restored — as long as
    /// enough of it is grabbable. 1700 leaves 220px on a 1920-wide screen,
    /// just over the threshold; 1800 would leave 120 and is deliberately
    /// *not* restored, which is what the sliver case below pins down.
    #[test]
    fn a_partly_offscreen_window_is_still_restored() {
        assert!(geometry_is_usable(&geometry(-300, 0, 1200, 800), SCREEN));
        assert!(geometry_is_usable(&geometry(1700, 0, 1200, 800), SCREEN));
    }

    #[test]
    fn a_sliver_of_a_window_is_not_enough() {
        assert!(!geometry_is_usable(&geometry(1900, 0, 1200, 800), SCREEN));
    }

    #[test]
    fn a_second_monitor_counts() {
        let two = &[(0, 0, 1920, 1080), (1920, 0, 1920, 1080)];
        assert!(geometry_is_usable(&geometry(2100, 100, 1200, 800), two));
    }
}

/// Opens the given page in a window of its own — see `crate::site_app`.
///
/// `url` comes from the chrome (the current tab's address, or the overflow
/// menu acting on it), and is checked here anyway: this is the one path that
/// turns a string into a whole window, and `is_navigable` is where every
/// other such decision is made.
///
/// `async` is load-bearing, not decoration. Tauri runs a synchronous command
/// on the main thread, and `WebviewWindowBuilder::build()` called from there
/// blocks the event loop — which is the very loop WebView2 needs to keep
/// pumping to finish creating the webview's controller. The result was a
/// window that appeared with a title and stayed empty forever, a `build()`
/// that never returned, and a browser frozen behind it: the main thread was
/// waiting on a message loop it was itself preventing from running. An
/// `async` command is dispatched to the runtime instead, and building a
/// window from a non-main thread is the path Tauri actually supports.
#[tauri::command]
pub async fn open_site_as_app(
    app: AppHandle,
    url: String,
    title: Option<String>,
) -> Result<(), String> {
    log::info!(
        "open_site_as_app: {}",
        crate::url_policy::normalize_host(&url)
    );
    let parsed = website_url(&url)?;
    crate::site_app::open(&app, &parsed, title, false).map(|_| ())
}

/// `url` as a website an app window or shortcut can be made for.
/// `ensure_navigable` alone let `browser://newtab` through -- a sentinel
/// only a tab knows how to open -- so the New Tab page produced a window
/// that showed nothing and a desktop shortcut that did nothing.
fn website_url(url: &str) -> Result<tauri::Url, String> {
    let parsed = tauri::Url::parse(url).map_err(|e| format!("That isn’t a URL: {e}"))?;
    let web = matches!(parsed.scheme(), "http" | "https")
        && !parsed.host_str().is_some_and(crate::url_policy::is_app_host);
    if web {
        Ok(parsed)
    } else {
        Err("Only a website can be opened as an app".into())
    }
}

/// Writes a desktop shortcut that opens the page as an app, and returns the
/// file it wrote so the UI can name it.
#[tauri::command]
pub async fn create_site_app_shortcut(
    app: AppHandle,
    url: String,
    title: Option<String>,
) -> Result<String, String> {
    let parsed = website_url(&url)?;
    let title = title
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| crate::site_app::title_for(&parsed));
    crate::site_app::create_shortcut_with_icon(&app, &parsed, &title)
        .await
        .map(|path| path.to_string_lossy().to_string())
}
