use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager};
use webview2_com::ContainsFullScreenElementChangedEventHandler;
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2;

use crate::commands::tabs::{pane_rect_for_tab, raise_webview, reposition_all_tabs};
use crate::state::browser_state::BrowserState;
use crate::state::tab_state::tab_webview_label;

/// Tells the Windows shell that `window` is (or is no longer) a genuine
/// fullscreen window.
///
/// This is the part that actually makes the taskbar go away, and it was
/// missing. Raising the window with `set_always_on_top` is not sufficient:
/// the taskbar is itself in the `HWND_TOPMOST` band, and within that band
/// the z-order comes down to activation, so the taskbar frequently ends up
/// painting over a "topmost" fullscreen window anyway — which is exactly
/// the symptom here. `ITaskbarList2::MarkFullscreenWindow` is the
/// documented way to ask the shell to stand down for a specific window; it
/// is what Chrome and Firefox use, and it works regardless of the taskbar's
/// own always-on-top and auto-hide settings.
///
/// Best-effort by design — if the shell interface can't be reached, the
/// window is still fullscreen and still topmost, just possibly with the
/// taskbar over it, which is strictly better than failing the transition.
#[cfg(windows)]
fn mark_fullscreen_to_shell(window: &tauri::Window, on: bool) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL};
    use windows::Win32::UI::Shell::{ITaskbarList2, TaskbarList};

    let hwnd = match window.hwnd() {
        Ok(hwnd) => HWND(hwnd.0),
        Err(e) => {
            log::warn!("could not resolve window handle for fullscreen: {e}");
            return;
        }
    };

    unsafe {
        let list: ITaskbarList2 = match CoCreateInstance(&TaskbarList, None, CLSCTX_ALL) {
            Ok(list) => list,
            Err(e) => {
                log::warn!("could not create ITaskbarList2 ({e}); taskbar may stay visible");
                return;
            }
        };
        if let Err(e) = list.HrInit() {
            log::warn!("ITaskbarList2::HrInit failed: {e}");
            return;
        }
        if let Err(e) = list.MarkFullscreenWindow(hwnd, on) {
            log::warn!("MarkFullscreenWindow({on}) failed: {e}");
        }
    }
}

#[cfg(not(windows))]
fn mark_fullscreen_to_shell(_window: &tauri::Window, _on: bool) {}

/// Forces the window to cover its monitor's *entire* area, not the work
/// area.
///
/// This is what actually leaves a strip of whatever is running behind
/// visible along the bottom of a "fullscreen" video. The window is created
/// with `"transparent": true` (the chrome is drawn over a transparent
/// surface with the page in a native child webview), so any region the
/// window doesn't cover isn't merely un-drawn — it is see-through, and the
/// desktop, the taskbar, or another application shows through it.
///
/// `set_fullscreen(true)` sizes the window to the monitor's **work area**
/// (`rcWork`), which excludes the taskbar — on a 1920x1080 screen with a
/// 48px taskbar that is 1920x1032, leaving exactly a 48px transparent band
/// at the bottom. Re-applying the full monitor rect (`rcMonitor`) closes
/// it. `reposition_all_tabs` then sizes the content webview from the
/// corrected `inner_size`, so the page fills the band too.
///
/// Idempotent and safe to call repeatedly — the fullscreen transition is
/// asynchronous, so this is applied again on the delayed pass in case the
/// window was still settling the first time.
#[cfg(windows)]
pub fn force_cover_monitor(window: &tauri::Window) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOOWNERZORDER,
    };

    let hwnd = match window.hwnd() {
        Ok(hwnd) => HWND(hwnd.0),
        Err(e) => {
            log::warn!("could not resolve window handle to cover the monitor: {e}");
            return;
        }
    };

    unsafe {
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if !GetMonitorInfoW(monitor, &mut info).as_bool() {
            log::warn!("GetMonitorInfo failed; fullscreen may not cover the taskbar");
            return;
        }
        let r = info.rcMonitor;
        if let Err(e) = SetWindowPos(
            hwnd,
            Some(HWND_TOPMOST),
            r.left,
            r.top,
            r.right - r.left,
            r.bottom - r.top,
            SWP_NOACTIVATE | SWP_NOOWNERZORDER,
        ) {
            log::warn!("could not resize window to the full monitor: {e}");
            return;
        }

        use windows::Win32::Foundation::RECT;
        use windows::Win32::UI::WindowsAndMessaging::{GetClientRect, GetWindowRect};
        let (mut wr, mut cr) = (RECT::default(), RECT::default());
        if GetWindowRect(hwnd, &mut wr).is_ok() && GetClientRect(hwnd, &mut cr).is_ok() {
            log::info!(
                "fullscreen geometry: monitor={}x{} window={}x{} client={}x{}",
                r.right - r.left,
                r.bottom - r.top,
                wr.right - wr.left,
                wr.bottom - wr.top,
                cr.right - cr.left,
                cr.bottom - cr.top,
            );
        }
    }
}

#[cfg(not(windows))]
pub fn force_cover_monitor(_window: &tauri::Window) {}

/// Holds the window inside the work area for as long as a split pane is
/// showing a fullscreen page.
///
/// The measurements that led here: on the pane path this module leaves the
/// window alone, and the window is stretched from the ordinary maximised rect
/// to the monitor's the instant a page inside it enters HTML fullscreen. That
/// is the WebView2 runtime expanding its host window — right when the page's
/// fullscreen *is* the window's, wrong when the video is meant to fill one
/// pane of a split screen, and not something `wry` does (its WebView2 backend
/// has no fullscreen handling at all; this was checked).
///
/// Putting the window back afterwards was tried first and does not work: the
/// runtime re-applies its size, so the last word is whoever writes last, and
/// something reacting to an event is by definition not that. The log said so
/// plainly — the rect was reclaimed and 400 ms later was the monitor's again.
///
/// So the size is refused rather than corrected. `WM_WINDOWPOSCHANGING` is
/// sent *before* a move or resize takes effect and hands over the proposed
/// rectangle to edit, so trimming it there means the enlargement never
/// happens — no flicker, no race, and nothing to undo. The clamp is only
/// armed while a pane-confined fullscreen is running; at every other moment
/// the window is the user's to size as they like, including the ordinary
/// whole-window fullscreen this module still performs.
#[cfg(windows)]
mod clamp {
    use std::sync::atomic::{AtomicBool, Ordering};

    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{IsZoomed, WINDOWPOS, WM_WINDOWPOSCHANGING};

    /// Whether the clamp is currently refusing enlargements.
    static ARMED: AtomicBool = AtomicBool::new(false);
    /// Whether the subclass has been installed. It is installed once and left
    /// in place: removing and re-adding it on every video would be more
    /// moving parts than leaving a proc that returns immediately when the flag
    /// above is clear.
    static INSTALLED: AtomicBool = AtomicBool::new(false);

    const SUBCLASS_ID: usize = 0x4472_6674;

    /// Arms or disarms the clamp, installing the subclass the first time.
    pub fn set(window: &tauri::Window, on: bool) {
        let Ok(handle) = window.hwnd() else { return };
        let hwnd = HWND(handle.0);

        if on && !INSTALLED.swap(true, Ordering::SeqCst) {
            let installed = unsafe { SetWindowSubclass(hwnd, Some(proc), SUBCLASS_ID, 0) };
            if !installed.as_bool() {
                INSTALLED.store(false, Ordering::SeqCst);
                log::warn!("could not watch the window's size; the taskbar may be covered");
                return;
            }
            log::info!("window: clamping enlargements to the work area from now on");
        }
        ARMED.store(on, Ordering::SeqCst);
    }

    /// Trims a proposed window rectangle to the monitor's work area.
    ///
    /// Only for a maximised window, and only downwards: this exists to stop
    /// the window growing over the strip the shell reserves for the taskbar,
    /// not to have an opinion about any other size. A window the user has
    /// sized themselves is theirs.
    unsafe extern "system" fn proc(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _id: usize,
        _data: usize,
    ) -> LRESULT {
        if message == WM_WINDOWPOSCHANGING && ARMED.load(Ordering::SeqCst) {
            unsafe {
                let position = lparam.0 as *mut WINDOWPOS;
                if !position.is_null() && IsZoomed(hwnd).as_bool() {
                    let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
                    let mut info = MONITORINFO {
                        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                        ..Default::default()
                    };
                    if GetMonitorInfoW(monitor, &mut info).as_bool() {
                        trim(&mut *position, &info.rcWork, &info.rcMonitor);
                    }
                }
            }
        }
        unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
    }

    /// The arithmetic, kept apart from the message plumbing so it can be
    /// tested without a window.
    pub(super) fn trim(position: &mut WINDOWPOS, work: &RECT, monitor: &RECT) {
        if work == monitor {
            return;
        }
        let bottom = position.y + position.cy;
        if bottom >= monitor.bottom && position.y <= work.top {
            position.cy = work.bottom - position.y;
        }
    }
}

/// Arms or disarms the clamp above. A no-op where there is nothing to clamp.
#[cfg(windows)]
pub fn set_work_area_clamp(window: &tauri::Window, on: bool) {
    clamp::set(window, on);
}

#[cfg(not(windows))]
pub fn set_work_area_clamp(_window: &tauri::Window, _on: bool) {}

/// Puts a maximised window back inside the work area if something has
/// stretched it over the whole monitor.
///
/// Nothing in this module does that on the split-pane path — and it happens
/// anyway. The measurements are unambiguous: a window sitting at the ordinary
/// maximised rect of `(-8,-8)-(1928,1040)` becomes `(0,0)-(1920,1080)` the
/// instant a page inside it enters HTML fullscreen, while still reporting
/// itself maximised, and stays there after the page leaves fullscreen again.
/// That is the WebView2 runtime expanding its host window, which is the right
/// thing to do when the page's fullscreen *is* the window's — and the wrong
/// thing when the video is meant to fill one pane of a split screen.
///
/// The consequence is the reported bug: the taskbar lives in the strip
/// between the work area's bottom edge and the monitor's, and a window lying
/// over that strip is a window the taskbar cannot be used through.
///
/// Windows recomputes a maximised window's rect from the work area when the
/// frame is invalidated, so the cheap fix is tried first; a window that is
/// still over the monitor afterwards is restored and maximised again, which
/// always recomputes but costs a visible frame. Doing nothing when the rect
/// is already right is what keeps this from flickering on every fullscreen.
#[cfg(windows)]
pub fn keep_inside_work_area(window: &tauri::Window) {
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowRect, IsZoomed, SetWindowPos, ShowWindow, SWP_FRAMECHANGED, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SW_MAXIMIZE, SW_RESTORE,
    };

    let Ok(hwnd) = window.hwnd() else { return };
    let hwnd = HWND(hwnd.0);

    unsafe {
        if !IsZoomed(hwnd).as_bool() {
            return;
        }
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if !GetMonitorInfoW(monitor, &mut info).as_bool() {
            return;
        }
        if info.rcWork == info.rcMonitor {
            return;
        }

        let mut rect = RECT::default();
        if GetWindowRect(hwnd, &mut rect).is_err() {
            return;
        }
        if rect.bottom < info.rcMonitor.bottom {
            return;
        }

        let _ = SetWindowPos(
            hwnd,
            None,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
        );

        let mut after = RECT::default();
        if GetWindowRect(hwnd, &mut after).is_ok() && after.bottom >= info.rcMonitor.bottom {
            let _ = ShowWindow(hwnd, SW_RESTORE);
            let _ = ShowWindow(hwnd, SW_MAXIMIZE);
            log::info!("window: reclaimed the taskbar strip by restoring and maximising again");
        } else {
            log::info!("window: reclaimed the taskbar strip with a frame change");
        }
    }
}

#[cfg(not(windows))]
pub fn keep_inside_work_area(_window: &tauri::Window) {}

/// What the window actually is right now, for the log.
///
/// Whether it covers the taskbar, and whether it sits in the band that paints
/// over one, are questions about the live window — not about which branch of
/// this module ran. They are asked here because the two have been confused
/// once already: the code took the right branch, left the window alone, and
/// the taskbar was still unreachable, which means something outside this
/// module is holding it. A line naming the rect, the topmost bit and the
/// maximised bit says which of those it is on the next report rather than the
/// one after.
#[cfg(windows)]
pub fn describe_window(window: &tauri::Window, when: &str) {
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongW, GetWindowRect, IsZoomed, GWL_EXSTYLE, WS_EX_TOPMOST,
    };

    let Ok(hwnd) = window.hwnd() else { return };
    let hwnd = HWND(hwnd.0);
    unsafe {
        let mut rect = RECT::default();
        if GetWindowRect(hwnd, &mut rect).is_err() {
            return;
        }
        let topmost = (GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOPMOST.0) != 0;
        let maximised = IsZoomed(hwnd).as_bool();

        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        let (work, full) = if GetMonitorInfoW(monitor, &mut info).as_bool() {
            (info.rcWork, info.rcMonitor)
        } else {
            (RECT::default(), RECT::default())
        };
        log::info!(
            "window {when}: rect=({},{})-({},{}) topmost={topmost} maximised={maximised} \
             work=({},{})-({},{}) monitor={}x{}",
            rect.left,
            rect.top,
            rect.right,
            rect.bottom,
            work.left,
            work.top,
            work.right,
            work.bottom,
            full.right - full.left,
            full.bottom - full.top,
        );
    }
}

#[cfg(not(windows))]
pub fn describe_window(_window: &tauri::Window, _when: &str) {}

/// Puts the OS window into (or out of) fullscreen for a page-triggered
/// fullscreen request.
///
/// Three things are needed on Windows, and the ordering between them
/// matters:
///
/// 1. `set_fullscreen` — makes the window borderless and (nearly)
///    monitor-sized.
/// 2. `force_cover_monitor` — corrects (1) from the *work area* to the
///    whole monitor. Without this the window stops 48px short of the
///    bottom on a screen with a taskbar, and since the window is
///    transparent that band shows whatever is behind it.
/// 3. `set_always_on_top` — lifts it out of the ordinary z-order so a
///    normal background window can't surface over the video.
/// 4. `mark_fullscreen_to_shell` — asks the shell to hide the taskbar,
///    which does not happen from being topmost alone since the taskbar
///    shares the topmost band.
///
/// On the way in the shell is told *after* the window is actually
/// fullscreen, since it inspects the window when marked; on the way out it
/// is told *first*, so the taskbar is restored before the window shrinks
/// and can't briefly leave a gap with nothing in it.
///
/// Errors are logged rather than discarded: silently swallowing them here
/// is what made the original failure so hard to see — the video simply
/// stayed the size of the old window with no indication why.
pub fn apply_window_fullscreen(window: &tauri::Window, on: bool) {
    if on {
        leave_maximized_state(window);
        set_shadow_inset(window, false);
        if let Err(e) = window.set_fullscreen(true) {
            log::warn!("set_fullscreen(true) failed: {e}");
        }
        force_cover_monitor(window);
        if let Err(e) = window.set_always_on_top(true) {
            log::warn!("set_always_on_top(true) failed: {e}");
        }
        mark_fullscreen_to_shell(window, true);
    } else {
        mark_fullscreen_to_shell(window, false);
        if let Err(e) = window.set_always_on_top(false) {
            log::warn!("set_always_on_top(false) failed: {e}");
        }
        if let Err(e) = window.set_fullscreen(false) {
            log::warn!("set_fullscreen(false) failed: {e}");
        }
        set_shadow_inset(window, true);
        restore_maximized_state(window);
    }
}

/// Takes the window back from whichever tab holds it in page fullscreen,
/// when that tab leaves the screen some way other than the page exiting
/// fullscreen itself — switched away from (Ctrl+Tab), closed (Ctrl+W), or
/// put into split view.
///
/// Those paths used to restore the window but say nothing to the chrome,
/// which only ever learns of fullscreen from the handler in `install`. That
/// handler never runs for them: a closed tab's webview is gone, and a tab
/// switched away from is still in fullscreen as far as its page knows. The
/// chrome therefore stayed unmounted — no tab strip, no toolbar — over a
/// window that was no longer fullscreen, with nothing on screen to get it
/// back. The page is asked to leave fullscreen too, so returning to it later
/// does not find a video still claiming the whole screen.
pub fn release_window(app: &AppHandle) {
    let held = app.state::<BrowserState>().fullscreen_tab_id.lock().take();
    let Some(id) = held else { return };
    if let Some(window) = app.get_window(&crate::browser_window::of_tab(app, &id)) {
        apply_window_fullscreen(&window, false);
    }
    if let Some(webview) = app.get_webview(&tab_webview_label(&id)) {
        let _ = webview.eval("document.fullscreenElement && document.exitFullscreen().catch(function () {})");
    }
    crate::browser_window::emit_to_tab_window(app, &id, "tab-fullscreen", serde_json::json!({ "id": id, "fullscreen": false }),
    );
}

/// Whether the window was maximized when fullscreen was entered, so the
/// state can be given back on exit.
///
/// A module-level flag rather than another field on `BrowserState`: it
/// belongs to this one transition, is only ever touched from the main
/// thread, and the app has a single window.
static WAS_MAXIMIZED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Takes the window out of the maximized state before it goes fullscreen.
///
/// This is the largest of the three gaps, and the least guessable. tao's
/// `WM_NCCALCSIZE` handler contains:
///
/// ```text
/// // adjust the maximized borderless window so it doesn't cover the taskbar
/// if util::is_maximized(window) {
///     params.rgrc[0] = monitor_info.monitorInfo.rcWork;
/// }
/// ```
///
/// The client area of a *maximized* window is therefore pinned to the work
/// area — deliberately, so a maximized borderless window doesn't hide the
/// taskbar. Measured on this machine: maximized gives a client rect of
/// exactly 1920x1032 against a 1920x1080 monitor.
///
/// Entering fullscreen from a maximized window keeps that flag set, so the
/// clamp keeps applying and the client area stays 48px short no matter what
/// the window rect is set to. Since the window is transparent, that 48px is
/// see-through and shows the desktop, the taskbar, or another running
/// application through the bottom of the video.
///
/// Dropping the maximized state first removes the clamp (verified: the
/// client area then follows the window rect). The state is restored on
/// exit so leaving fullscreen returns to a maximized window, not a small
/// floating one.
fn leave_maximized_state(window: &tauri::Window) {
    let maximized = window.is_maximized().unwrap_or(false);
    WAS_MAXIMIZED.store(maximized, std::sync::atomic::Ordering::Relaxed);
    if maximized {
        if let Err(e) = window.unmaximize() {
            log::warn!("unmaximize before fullscreen failed: {e}");
        }
    }
}

fn restore_maximized_state(window: &tauri::Window) {
    if WAS_MAXIMIZED.swap(false, std::sync::atomic::Ordering::Relaxed) {
        if let Err(e) = window.maximize() {
            log::warn!("restoring maximized state after fullscreen failed: {e}");
        }
    }
}

/// Turns the window's drop shadow off for the duration of fullscreen, and
/// back on afterwards.
///
/// This is the last piece of the "fullscreen doesn't reach the edges"
/// problem, and the least obvious. The window is `decorations: false` plus
/// `shadow: true`, and tao handles that combination in `WM_NCCALCSIZE` by
/// *shrinking the client area* — `calculate_insets_for_dpi` returns a frame
/// thickness on the left, right and bottom to leave room for the shadow to
/// be drawn outside it.
///
/// The consequence is that the client area is always a few pixels smaller
/// than the window on three sides, no matter what the window rect is set
/// to. Normally invisible; in fullscreen over a transparent window it is a
/// thin see-through border along those exact three edges, showing whatever
/// application is behind. Clearing the shadow clears the flag tao keys that
/// inset off, so client area and window rect finally coincide.
///
/// Restored on exit — the shadow is what gives the normal windowed chrome
/// its edge definition.
fn set_shadow_inset(window: &tauri::Window, enabled: bool) {
    if let Err(e) = window.set_shadow(enabled) {
        log::warn!("set_shadow({enabled}) failed: {e}");
    }
}

/// Suspends or re-applies the *z-order* part of fullscreen when the window
/// loses or regains focus, without leaving fullscreen.
///
/// Covering everything is only the right behaviour while this window is the
/// one the user is actually looking at. Held unconditionally, the topmost
/// flag and the shell's fullscreen marking mean that alt-tabbing away from
/// a fullscreen video leaves the browser pinned over whatever the user
/// switched to, with the taskbar still suppressed — the window is
/// unreachable except by closing the video. Chrome and Firefox both drop
/// out of the topmost band on deactivation and take it back on
/// reactivation; this matches that.
///
/// The window stays fullscreen throughout, so the video does not resize and
/// nothing is re-laid-out — only the stacking changes.
pub fn set_fullscreen_z_order_active(window: &tauri::Window, active: bool) {
    if let Err(e) = window.set_always_on_top(active) {
        log::warn!("set_always_on_top({active}) on focus change failed: {e}");
    }
    mark_fullscreen_to_shell(window, active);
    if active {
        force_cover_monitor(window);
    }
}

/// Whether this change is about the whole window or only a split pane.
///
/// Entering, split view decides: while the screen is divided, a page's
/// fullscreen request is answered inside the window and the OS window is left
/// alone entirely.
///
/// It asks whether split view is *on*, not whether this particular tab has a
/// pane rect, and that difference is the fix for the bug reported against the
/// first version of this. Basing it on the tab meant that any moment the
/// lookup came back empty — a tab not assigned to a pane, a pane list arriving
/// a beat late — took the other branch and put the whole window into
/// fullscreen: the taskbar was suppressed and the window pinned over
/// everything while the user was, as far as they were concerned, looking at a
/// split screen. Whatever the reason for an empty lookup, a divided screen is
/// never the moment to take over the machine.
///
/// Leaving, *what was done* decides — and the two can disagree, which is the
/// other half of what this exists to prevent.
///
/// Split view can be toggled from the keyboard while a video is fullscreen,
/// and the browser's chrome is hidden then, so the shortcut is the only way
/// in — a tab can be in no pane when it goes fullscreen and in one by the
/// time it comes back. Asking the pane again on the way out took the confined
/// branch, which does not undo a *window* fullscreen: the window stayed
/// pinned over everything with the shell still told to keep the taskbar out
/// of the way, and the browser's own chrome still collapsed. Nothing short of
/// closing the tab got out of it.
///
/// `holds_the_window` is the record of what was done — this tab being the one
/// `BrowserState::fullscreen_tab_id` names.
fn takes_whole_window(entering: bool, split_view_active: bool, holds_the_window: bool) -> bool {
    if entering {
        !split_view_active
    } else {
        holds_the_window
    }
}

/// Installs WebView2's `ContainsFullScreenElementChanged` handler on a tab
/// (called once per tab from `commands::tabs::create_tab`, alongside the
/// other native installs there). Without this, a page's own HTML5
/// Fullscreen API request (e.g. YouTube's fullscreen button) only expands
/// the `<video>` element within the existing content rect — it never
/// resizes past the toolbar/tab bar/bookmarks bar, since nothing tells this
/// app's own chrome or the tab's webview bounds to change. This makes it a
/// *real* fullscreen instead: the tab's content webview is resized to cover
/// the entire window (on top of the chrome underneath, which is still
/// there, just fully occluded) and the OS window itself goes fullscreen —
/// matching how other browsers behave for the same page-triggered API. Reversed
/// automatically when the page (or the user via Esc, which WebView2 handles
/// on its own without any code here) exits fullscreen.
pub fn install(webview2: &ICoreWebView2, app: AppHandle, id: String) {
    let handler = ContainsFullScreenElementChangedEventHandler::create(Box::new(
        move |sender, _args| {
            let Some(sender) = sender else { return Ok(()) };
            let mut contains = windows::core::BOOL(0);
            let _ = unsafe { sender.ContainsFullScreenElement(&mut contains) };
            let is_fullscreen = contains.as_bool();

            // The window this tab is in now — it may have been dragged out
            // into another since this handler was installed.
            let window_label = crate::browser_window::of_tab(&app, &id);
            let Some(window) = app.get_window(&window_label) else {
                return Ok(());
            };
            let Some(webview) = app.get_webview(&tab_webview_label(&id)) else {
                return Ok(());
            };

            let pane_rect = pane_rect_for_tab(&app, &id);

            let holds_the_window = {
                let state = app.state::<BrowserState>();
                let held = state.fullscreen_tab_id.lock();
                held.as_deref() == Some(id.as_str())
            };

            let split_view_active = !app.state::<BrowserState>().panes_in(&window_label).is_empty();
            let window_level =
                takes_whole_window(is_fullscreen, split_view_active, holds_the_window);

            log::info!(
                "fullscreen: tab={id} entering={is_fullscreen} in_pane={} split={split_view_active} holds_window={holds_the_window} -> {}",
                pane_rect.is_some(),
                if window_level { "whole window" } else { "pane" },
            );
            describe_window(
                &window,
                if is_fullscreen {
                    "before entering"
                } else {
                    "before leaving"
                },
            );

            if !window_level {
                match (is_fullscreen, pane_rect) {
                    (true, Some((left, top, pane_w, pane_h))) => {
                        let _ = webview.set_position(LogicalPosition::new(left, top));
                        let _ = webview.set_size(LogicalSize::new(pane_w, pane_h));
                        raise_webview(&webview);
                    }
                    _ => {
                        let _ = reposition_all_tabs(&app);
                    }
                }
                set_work_area_clamp(&window, is_fullscreen);
                keep_inside_work_area(&window);
            } else {
                set_work_area_clamp(&window, false);

                {
                    let state = app.state::<BrowserState>();
                    let mut fullscreen_tab = state.fullscreen_tab_id.lock();
                    *fullscreen_tab = if is_fullscreen {
                        Some(id.clone())
                    } else {
                        None
                    };
                }

                if is_fullscreen {
                    crate::commands::tabs::hide_overlay_in(&app, &window_label);
                }

                apply_window_fullscreen(&window, is_fullscreen);

                let _ = reposition_all_tabs(&app);
                if is_fullscreen {
                    raise_webview(&webview);
                }

                let app_retry = app.clone();
                let label_retry = window_label.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(120)).await;
                    if is_fullscreen {
                        if let Some(window) = app_retry.get_window(&label_retry) {
                            force_cover_monitor(&window);
                        }
                    }
                    let _ = reposition_all_tabs(&app_retry);
                });
            }

            {
                let app_after = app.clone();
                let when = if is_fullscreen {
                    "after entering"
                } else {
                    "after leaving"
                };
                let settled_level = window_level;
                let label_after = window_label.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(400)).await;
                    if let Some(window) = app_after.get_window(&label_after) {
                        if !settled_level {
                            keep_inside_work_area(&window);
                        }
                        describe_window(&window, when);
                    }
                });
            }

            if window_level {
                crate::browser_window::emit_to_tab_window(&app, &id, "tab-fullscreen", serde_json::json!({ "id": id, "fullscreen": is_fullscreen }),
                );
            }

            Ok(())
        },
    ));

    let mut token = 0i64;
    let _ = unsafe { webview2.add_ContainsFullScreenElementChanged(&handler, &mut token) };
}

#[cfg(test)]
mod tests {
    use super::takes_whole_window;

    /// The ordinary pair, outside split view: the tab takes the window and
    /// gives it back.
    #[test]
    fn a_tab_outside_split_view_owns_the_window_both_ways() {
        assert!(takes_whole_window(true, false, false));
        assert!(takes_whole_window(false, false, true));
    }

    /// The reported bug. While the screen is divided, a fullscreen request is
    /// answered inside the window: the OS window is not enlarged, not pinned
    /// on top, and the shell is never asked to take the taskbar away.
    #[test]
    fn split_view_keeps_fullscreen_inside_the_window() {
        assert!(!takes_whole_window(true, true, false));
        assert!(!takes_whole_window(false, true, false));
    }

    /// And the reason it is asked of split view as a whole rather than of the
    /// tab: an empty pane lookup — a tab with no pane, a list arriving a beat
    /// late — must not be read as permission to take over the machine.
    #[test]
    fn a_tab_with_no_pane_of_its_own_still_leaves_the_window_alone() {
        assert!(!takes_whole_window(true, true, false));
    }

    /// Split view turned on *while* the video was fullscreen: the window is
    /// what was made fullscreen, so the window is what has to be given back.
    /// Answering "leave it" here is what left the taskbar suppressed and the
    /// window pinned on top with no way out.
    #[test]
    fn a_window_fullscreen_is_undone_even_after_split_view_turns_on() {
        assert!(takes_whole_window(false, true, true));
    }

    /// The mirror image: nothing took the window, so nothing may hand it back
    /// — `apply_window_fullscreen(false)` on a window that was never
    /// fullscreen drops it out of always-on-top and un-maximises it for no
    /// reason.
    #[test]
    fn a_fullscreen_that_never_took_the_window_never_returns_it() {
        assert!(!takes_whole_window(false, false, false));
    }
}

#[cfg(all(test, windows))]
mod clamp_tests {
    use super::clamp::trim;
    use windows::Win32::Foundation::RECT;
    use windows::Win32::UI::WindowsAndMessaging::WINDOWPOS;

    const MONITOR: RECT = RECT {
        left: 0,
        top: 0,
        right: 1920,
        bottom: 1080,
    };
    /// A 48-pixel taskbar along the bottom, which is what the machine this was
    /// reported on has.
    const WORK: RECT = RECT {
        left: 0,
        top: 0,
        right: 1920,
        bottom: 1032,
    };

    fn proposed(x: i32, y: i32, cx: i32, cy: i32) -> WINDOWPOS {
        WINDOWPOS {
            x,
            y,
            cx,
            cy,
            ..Default::default()
        }
    }

    /// The move this exists to refuse: the runtime asking for the whole
    /// monitor while a video fills one pane of a split screen.
    #[test]
    fn an_enlargement_over_the_taskbar_is_trimmed_back_to_the_work_area() {
        let mut position = proposed(0, 0, 1920, 1080);
        trim(&mut position, &WORK, &MONITOR);
        assert_eq!(position.cy, 1032);
        assert_eq!(
            position.cx, 1920,
            "the width is none of this rule's business"
        );
    }

    /// An ordinary maximised window overhangs by the invisible resize border.
    /// Trimming that would leave a visible gap along the screen's edges on
    /// every maximised window, fullscreen or not.
    #[test]
    fn the_ordinary_maximised_overhang_is_left_alone() {
        let mut position = proposed(-8, -8, 1936, 1048);
        trim(&mut position, &WORK, &MONITOR);
        assert_eq!(position.cy, 1048);
    }

    /// Nothing reserved, nothing to protect — a monitor with no taskbar strip
    /// must not have its windows shortened.
    #[test]
    fn a_monitor_with_no_reserved_strip_is_untouched() {
        let mut position = proposed(0, 0, 1920, 1080);
        trim(&mut position, &MONITOR, &MONITOR);
        assert_eq!(position.cy, 1080);
    }

    /// A window somewhere in the middle of the screen is the user's business.
    #[test]
    fn a_window_that_is_not_reaching_the_edge_is_the_users_own() {
        let mut position = proposed(200, 100, 800, 600);
        trim(&mut position, &WORK, &MONITOR);
        assert_eq!(position.cy, 600);
    }
}
