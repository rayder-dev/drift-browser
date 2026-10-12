//! The Genie effect: the window shrinks into its taskbar button when it is
//! minimised and grows out of it when it is brought back.
//!
//! Windows has no such animation, so it is drawn here. The window is
//! photographed, a borderless layered window the size of the photograph is put
//! over it, and every frame of that window shows the photograph squeezed row by
//! row towards the taskbar button (see `row_map`): the bottom of the window
//! reaches the button first and the top follows, which is what makes the
//! funnel. The real window minimises (or is restored) underneath it at the
//! moment the overlay has taken its place, so nothing flashes.
//!
//! Only a taskbar along the bottom edge is handled; on any other edge, or
//! when the button cannot be found, the window minimises and restores the
//! ordinary way.
//!
//! The animation runs on its own thread, so the browser does not freeze while
//! it plays. The real work of minimising or restoring is handed back to the
//! window's own thread as a `WM_SYSCOMMAND` that the subclass lets through.

/// Where one row of the window is, `q` of the way into collapsing: 0 is the
/// window as it was, 1 is a line the width of the taskbar button.
#[cfg(any(windows, test))]
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct RowMap {
    /// Vertical position of the row's top edge, in screen pixels.
    pub y: f32,
    /// Half the row's width.
    pub half: f32,
    /// Horizontal centre of the row.
    pub centre: f32,
}

/// The window's rectangle and the taskbar button it collapses into, in screen
/// pixels.
#[cfg(any(windows, test))]
#[derive(Clone, Copy, Debug)]
pub(crate) struct Geometry {
    pub left: f32,
    pub top: f32,
    pub width: f32,
    pub height: f32,
    pub button_centre: f32,
    pub button_top: f32,
    pub button_width: f32,
}

#[cfg(any(windows, test))]
fn smooth(x: f32) -> f32 {
    let x = x.clamp(0.0, 1.0);
    x * x * (3.0 - 2.0 * x)
}

/// How much later the top of the window sets off than its bottom, as a share
/// of the whole movement. The larger it is, the longer the funnel's neck.
#[cfg(any(windows, test))]
const TOP_LAG: f32 = 0.5;

/// `s` is how far down the window the row is (0 top, 1 bottom), `q` how far
/// the whole window has collapsed.
#[cfg(any(windows, test))]
pub(crate) fn row_map(s: f32, q: f32, g: &Geometry) -> RowMap {
    // The bottom row leaves first, the top one last; each has its own 0..1.
    let u = ((q - (1.0 - s) * TOP_LAG) / (1.0 - TOP_LAG)).clamp(0.0, 1.0);
    let squeeze = smooth(u);
    // Moving down speeds up, like something being drawn in.
    let fall = u * u * (3.0 - 2.0 * u) * 0.35 + u * u * u * 0.65;
    let y_here = g.top + s * g.height;
    let y = y_here + (g.button_top - y_here) * fall;
    let width = g.width + (g.button_width - g.width) * squeeze;
    let here = g.left + g.width / 2.0;
    let centre = here + (g.button_centre - here) * squeeze;
    RowMap { y, half: width / 2.0, centre }
}

/// Draws the window collapsed to `q` into `out`, a buffer of `out_w` x `out_h`
/// pixels whose top-left corner is the screen point (`origin_x`, `origin_y`).
/// `src` is the photograph, `src_w` x `src_h`, premultiplied BGRA.
///
/// The rows are mapped forwards (each source row to where it lands) and the
/// output rows between two neighbours are filled from them, which is what keeps
/// the picture free of holes however hard the rows are squeezed together.
#[cfg(any(windows, test))]
#[allow(clippy::too_many_arguments)]
pub(crate) fn render(
    src: &[u32],
    src_w: usize,
    src_h: usize,
    g: &Geometry,
    q: f32,
    out: &mut [u32],
    out_w: usize,
    out_h: usize,
    origin_x: f32,
    origin_y: f32,
) {
    out.fill(0);
    if src_w == 0 || src_h == 0 || src.len() < src_w * src_h {
        return;
    }
    // Edges of the rows, top of the first to bottom of the last.
    let mut previous = row_map(0.0, q, g);
    for row in 0..src_h {
        let next = row_map((row + 1) as f32 / src_h as f32, q, g);
        let y0 = previous.y - origin_y;
        let y1 = next.y - origin_y;
        let first = y0.ceil().max(0.0) as i64;
        let last = (y1.ceil() as i64).min(out_h as i64);
        let span = (y1 - y0).max(f32::EPSILON);
        for y in first..last {
            let t = ((y as f32 - y0) / span).clamp(0.0, 1.0);
            let half = previous.half + (next.half - previous.half) * t;
            let centre = previous.centre + (next.centre - previous.centre) * t - origin_x;
            let x0 = (centre - half).round().max(0.0) as i64;
            let x1 = ((centre + half).round() as i64).min(out_w as i64);
            if x1 <= x0 {
                continue;
            }
            let width = (x1 - x0) as f32;
            let line = &src[row * src_w..(row + 1) * src_w];
            let target = &mut out[y as usize * out_w..(y as usize + 1) * out_w];
            for x in x0..x1 {
                let sx = (((x - x0) as f32 + 0.5) / width * src_w as f32) as usize;
                target[x as usize] = line[sx.min(src_w - 1)];
            }
        }
        previous = next;
    }
}

#[cfg(windows)]
pub use imp::{install, minimize};

#[cfg(not(windows))]
pub fn install(_window: &tauri::Window, _app: &tauri::AppHandle) {}

#[cfg(not(windows))]
pub fn minimize(window: &tauri::Window) {
    let _ = window.minimize();
}

#[cfg(windows)]
mod imp {
    use super::{render, Geometry};
    use std::collections::{HashMap, HashSet};
    use std::ffi::c_void;
    use std::sync::{Arc, LazyLock, OnceLock};
    use std::time::{Duration, Instant};

    use parking_lot::Mutex;
    use tauri::Manager;
    use windows::core::w;
    use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM};
    use windows::Win32::Graphics::Dwm::{
        DwmFlush, DwmGetWindowAttribute, DwmSetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS,
        DWMWA_TRANSITIONS_FORCEDISABLED,
    };
    use windows::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC,
        SelectObject, AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
        BLENDFUNCTION, CAPTUREBLT, DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ, SRCCOPY,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationTreeWalker,
    };
    use windows::Win32::UI::Shell::{
        DefSubclassProc, SHAppBarMessage, SetWindowSubclass, ABE_BOTTOM, ABM_GETTASKBARPOS,
        APPBARDATA,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, FindWindowW, IsIconic,
        IsWindowVisible, PeekMessageW, PostMessageW, RegisterClassExW, ShowWindow,
        TranslateMessage, UpdateLayeredWindow, MSG, PM_REMOVE, SW_SHOWNOACTIVATE, ULW_ALPHA,
        WM_SYSCOMMAND, WNDCLASSEXW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
        WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
    };

    const SUBCLASS_ID: usize = 0x4472_6647;
    const SC_MINIMIZE: usize = 0xF020;
    const SC_RESTORE: usize = 0xF120;

    const MINIMIZE_MS: u64 = 300;
    const RESTORE_MS: u64 = 340;
    /// How long the overlay stays over a window that has just been brought
    /// back: a webview shows its own blank for a frame or two on the way up.
    const REPAINT_HOLD: Duration = Duration::from_millis(110);

    static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

    /// The window as it looked when it was minimised, which is what comes back
    /// out of the taskbar button.
    struct Snapshot {
        rect: RECT,
        width: usize,
        height: usize,
        pixels: Vec<u32>,
    }

    static SNAPSHOTS: LazyLock<Mutex<HashMap<isize, Arc<Snapshot>>>> =
        LazyLock::new(Default::default);
    /// Windows whose animation is playing: a second click on the taskbar
    /// button meanwhile would start a second one on top of it.
    static BUSY: LazyLock<Mutex<HashSet<isize>>> = LazyLock::new(Default::default);
    /// Windows whose next minimise/restore command is the animation handing the
    /// real work back, so the subclass must let it through.
    static LET_THROUGH: LazyLock<Mutex<HashSet<isize>>> = LazyLock::new(Default::default);

    #[derive(Clone, Copy, PartialEq)]
    enum Direction {
        Minimize,
        Restore,
    }

    fn enabled() -> bool {
        APP.get().is_some_and(|app| {
            app.state::<crate::settings::storage::SettingsState>()
                .settings
                .lock()
                .genie_effect
        })
    }

    pub fn install(window: &tauri::Window, app: &tauri::AppHandle) {
        let _ = APP.set(app.clone());
        let Ok(handle) = window.hwnd() else { return };
        let hwnd = HWND(handle.0);
        unsafe {
            // The system's own zoom animation for minimise and restore would
            // play under this one.
            let disabled: i32 = 1;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_TRANSITIONS_FORCEDISABLED,
                &disabled as *const _ as *const c_void,
                std::mem::size_of_val(&disabled) as u32,
            );
            if !SetWindowSubclass(hwnd, Some(proc), SUBCLASS_ID, 0).as_bool() {
                log::warn!("could not intercept minimise for the genie effect");
            }
        }
    }

    /// The window's own minimise button: the same command a click on its
    /// taskbar button sends, so both take the same road through `proc`.
    pub fn minimize(window: &tauri::Window) {
        match window.hwnd() {
            Ok(handle) => unsafe {
                let _ = PostMessageW(
                    Some(HWND(handle.0)),
                    WM_SYSCOMMAND,
                    WPARAM(SC_MINIMIZE),
                    LPARAM(0),
                );
            },
            Err(_) => {
                let _ = window.minimize();
            }
        }
    }

    unsafe extern "system" fn proc(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _id: usize,
        _data: usize,
    ) -> LRESULT {
        if message == WM_SYSCOMMAND {
            let command = wparam.0 & 0xFFF0;
            let key = hwnd.0 as isize;
            if command == SC_MINIMIZE || command == SC_RESTORE {
                if LET_THROUGH.lock().remove(&key) {
                    return unsafe { DefSubclassProc(hwnd, message, wparam, lparam) };
                }
                if BUSY.lock().contains(&key) {
                    return LRESULT(0);
                }
                if enabled() && start(hwnd, command == SC_MINIMIZE) {
                    return LRESULT(0);
                }
            }
        }
        unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
    }

    /// Starts the animation if there is one to play. `false` leaves the
    /// command to the system.
    fn start(hwnd: HWND, minimizing: bool) -> bool {
        let key = hwnd.0 as isize;
        let iconic = unsafe { IsIconic(hwnd) }.as_bool();
        let snapshot = if minimizing {
            if iconic || !unsafe { IsWindowVisible(hwnd) }.as_bool() {
                return false;
            }
            match capture(hwnd) {
                Some(snapshot) => {
                    let snapshot = Arc::new(snapshot);
                    SNAPSHOTS.lock().insert(key, snapshot.clone());
                    snapshot
                }
                None => return false,
            }
        } else {
            // Un-maximising is also `SC_RESTORE`; only a minimised window comes
            // out of the taskbar.
            if !iconic {
                return false;
            }
            match SNAPSHOTS.lock().get(&key) {
                Some(snapshot) => snapshot.clone(),
                None => return false,
            }
        };
        BUSY.lock().insert(key);
        let direction = if minimizing { Direction::Minimize } else { Direction::Restore };
        std::thread::spawn(move || {
            run(key, snapshot, direction);
            BUSY.lock().remove(&key);
        });
        true
    }

    /// Photographs the window as it is on screen.
    fn capture(hwnd: HWND) -> Option<Snapshot> {
        unsafe {
            let mut rect = RECT::default();
            DwmGetWindowAttribute(
                hwnd,
                DWMWA_EXTENDED_FRAME_BOUNDS,
                &mut rect as *mut _ as *mut c_void,
                std::mem::size_of::<RECT>() as u32,
            )
            .ok()?;
            let width = (rect.right - rect.left).max(0) as usize;
            let height = (rect.bottom - rect.top).max(0) as usize;
            if width == 0 || height == 0 {
                return None;
            }
            let screen = GetDC(None);
            let memory = CreateCompatibleDC(Some(screen));
            let info = bitmap_info(width as i32, height as i32);
            let mut bits: *mut c_void = std::ptr::null_mut();
            let bitmap = CreateDIBSection(Some(memory), &info, DIB_RGB_COLORS, &mut bits, None, 0);
            let result = match bitmap {
                Ok(bitmap) if !bits.is_null() => {
                    let old = SelectObject(memory, bitmap.into());
                    let copied = BitBlt(
                        memory,
                        0,
                        0,
                        width as i32,
                        height as i32,
                        Some(screen),
                        rect.left,
                        rect.top,
                        SRCCOPY | CAPTUREBLT,
                    )
                    .is_ok();
                    let pixels = copied.then(|| {
                        let slice = std::slice::from_raw_parts(bits as *const u32, width * height);
                        // A screen grab carries no alpha: every pixel is solid.
                        slice.iter().map(|p| p | 0xFF00_0000).collect::<Vec<u32>>()
                    });
                    SelectObject(memory, old);
                    let _ = DeleteObject(bitmap.into());
                    pixels
                }
                _ => None,
            };
            let _ = DeleteDC(memory);
            ReleaseDC(None, screen);
            result.map(|pixels| Snapshot { rect, width, height, pixels })
        }
    }

    fn bitmap_info(width: i32, height: i32) -> BITMAPINFO {
        BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                // Negative: rows run top to bottom.
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        }
    }

    /// The taskbar button this window's icon is on, as a screen rectangle.
    /// A taskbar that is not along the bottom is not handled.
    fn find_button() -> Option<RECT> {
        unsafe {
            let mut bar = APPBARDATA {
                cbSize: std::mem::size_of::<APPBARDATA>() as u32,
                ..Default::default()
            };
            if SHAppBarMessage(ABM_GETTASKBARPOS, &mut bar) == 0 || bar.uEdge != ABE_BOTTOM {
                return None;
            }
            let bar_rect = bar.rc;
            if let Some(found) = find_button_in_taskbar() {
                // Guard against a button that is not on this taskbar at all.
                if found.top >= bar_rect.top - 4 && found.bottom <= bar_rect.bottom + 4 {
                    return Some(found);
                }
            }
            // The button cannot be located: collapse into the middle of the bar,
            // where Windows 11 keeps its icons.
            let centre = (bar_rect.left + bar_rect.right) / 2;
            Some(RECT {
                left: centre - 24,
                right: centre + 24,
                top: bar_rect.top,
                bottom: bar_rect.bottom,
            })
        }
    }

    fn find_button_in_taskbar() -> Option<RECT> {
        unsafe {
            let tray = FindWindowW(w!("Shell_TrayWnd"), None).ok()?;
            let automation: IUIAutomation =
                CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()?;
            let root = automation.ElementFromHandle(tray).ok()?;
            let walker = automation.ControlViewWalker().ok()?;
            search(&walker, &root, 0)
        }
    }

    /// Depth-first through the taskbar's elements for the button named after
    /// the browser, with a depth limit so a surprising tree cannot run away.
    fn search(
        walker: &IUIAutomationTreeWalker,
        element: &IUIAutomationElement,
        depth: u32,
    ) -> Option<RECT> {
        if depth > 6 {
            return None;
        }
        unsafe {
            let mut child = walker.GetFirstChildElement(element).ok();
            while let Some(current) = child {
                if let Ok(name) = current.CurrentName() {
                    if name.to_string().to_lowercase().contains("drift") {
                        if let Ok(rect) = current.CurrentBoundingRectangle() {
                            if rect.right > rect.left && rect.bottom > rect.top {
                                return Some(rect);
                            }
                        }
                    }
                }
                if let Some(found) = search(walker, &current, depth + 1) {
                    return Some(found);
                }
                child = walker.GetNextSiblingElement(&current).ok();
            }
        }
        None
    }

    fn ease(t: f32) -> f32 {
        let t = t.clamp(0.0, 1.0);
        t * t * (3.0 - 2.0 * t)
    }

    /// The animation itself, on its own thread.
    fn run(key: isize, snapshot: Arc<Snapshot>, direction: Direction) {
        let hwnd = HWND(key as *mut c_void);
        let hand_back = |command: usize| unsafe {
            LET_THROUGH.lock().insert(key);
            let _ = PostMessageW(Some(hwnd), WM_SYSCOMMAND, WPARAM(command), LPARAM(0));
        };
        let command = if direction == Direction::Minimize { SC_MINIMIZE } else { SC_RESTORE };

        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
        let Some(button) = find_button() else {
            hand_back(command);
            return;
        };
        let rect = snapshot.rect;
        let geometry = Geometry {
            left: rect.left as f32,
            top: rect.top as f32,
            width: snapshot.width as f32,
            height: snapshot.height as f32,
            button_centre: (button.left + button.right) as f32 / 2.0,
            button_top: button.top as f32 + (button.bottom - button.top) as f32 * 0.35,
            button_width: ((button.right - button.left) as f32 * 0.6).max(12.0),
        };
        // The overlay covers the window and the stretch of screen down to the
        // taskbar's bottom edge.
        let left = rect.left.min(button.left);
        let top = rect.top;
        let right = rect.right.max(button.right);
        let bottom = rect.bottom.max(button.bottom);
        let out_w = (right - left) as usize;
        let out_h = (bottom - top) as usize;

        unsafe {
            let Some(overlay) = Overlay::new(left, top, out_w, out_h) else {
                hand_back(command);
                return;
            };
            let draw = |q: f32| {
                render(
                    &snapshot.pixels,
                    snapshot.width,
                    snapshot.height,
                    &geometry,
                    q,
                    overlay.pixels(),
                    out_w,
                    out_h,
                    left as f32,
                    top as f32,
                );
                overlay.present();
            };

            let (from, to, millis) = match direction {
                Direction::Minimize => (0.0_f32, 1.0_f32, MINIMIZE_MS),
                Direction::Restore => (1.0_f32, 0.0_f32, RESTORE_MS),
            };
            // The first frame is the window exactly as it is (minimising) or
            // the line it will grow from (restoring); only once it is on screen
            // does the real window go.
            draw(from);
            if direction == Direction::Minimize {
                hand_back(SC_MINIMIZE);
            }
            let began = Instant::now();
            loop {
                let t = began.elapsed().as_secs_f32() / (millis as f32 / 1000.0);
                if t >= 1.0 {
                    break;
                }
                draw(from + (to - from) * ease(t));
                let _ = DwmFlush();
                overlay.pump();
            }
            draw(to);
            if direction == Direction::Restore {
                hand_back(SC_RESTORE);
                // Until the window is really back and has had time to paint.
                let deadline = Instant::now() + Duration::from_millis(600);
                while IsIconic(hwnd).as_bool() && Instant::now() < deadline {
                    std::thread::sleep(Duration::from_millis(8));
                }
                std::thread::sleep(REPAINT_HOLD);
            }
            drop(overlay);
        }
    }

    unsafe extern "system" fn overlay_proc(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        unsafe { DefWindowProcW(hwnd, message, wparam, lparam) }
    }

    /// The borderless, click-through layered window the frames are shown in.
    struct Overlay {
        hwnd: HWND,
        screen: HDC,
        memory: HDC,
        bitmap: HBITMAP,
        old: HGDIOBJ,
        bits: *mut u32,
        left: i32,
        top: i32,
        width: usize,
        height: usize,
    }

    impl Overlay {
        unsafe fn new(left: i32, top: i32, width: usize, height: usize) -> Option<Self> {
            unsafe {
                let module = GetModuleHandleW(None).ok()?;
                let class = w!("DriftGenieOverlay");
                let description = WNDCLASSEXW {
                    cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                    lpfnWndProc: Some(overlay_proc),
                    hInstance: module.into(),
                    lpszClassName: class,
                    ..Default::default()
                };
                // Registered again by every animation: the second time it
                // fails as already existing, which is fine.
                RegisterClassExW(&description);
                let hwnd = CreateWindowExW(
                    WS_EX_LAYERED
                        | WS_EX_TOPMOST
                        | WS_EX_TOOLWINDOW
                        | WS_EX_NOACTIVATE
                        | WS_EX_TRANSPARENT,
                    class,
                    w!(""),
                    WS_POPUP,
                    left,
                    top,
                    width as i32,
                    height as i32,
                    None,
                    None,
                    Some(module.into()),
                    None,
                )
                .ok()?;
                let screen = GetDC(None);
                let memory = CreateCompatibleDC(Some(screen));
                let info = bitmap_info(width as i32, height as i32);
                let mut bits: *mut c_void = std::ptr::null_mut();
                let bitmap =
                    match CreateDIBSection(Some(memory), &info, DIB_RGB_COLORS, &mut bits, None, 0)
                    {
                        Ok(bitmap) if !bits.is_null() => bitmap,
                        _ => {
                            let _ = DeleteDC(memory);
                            ReleaseDC(None, screen);
                            let _ = DestroyWindow(hwnd);
                            return None;
                        }
                    };
                let old = SelectObject(memory, bitmap.into());
                let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                Some(Self {
                    hwnd,
                    screen,
                    memory,
                    bitmap,
                    old,
                    bits: bits as *mut u32,
                    left,
                    top,
                    width,
                    height,
                })
            }
        }

        #[allow(clippy::mut_from_ref)]
        fn pixels(&self) -> &mut [u32] {
            unsafe { std::slice::from_raw_parts_mut(self.bits, self.width * self.height) }
        }

        fn present(&self) {
            unsafe {
                let origin = POINT { x: self.left, y: self.top };
                let size = SIZE { cx: self.width as i32, cy: self.height as i32 };
                let source = POINT { x: 0, y: 0 };
                let blend = BLENDFUNCTION {
                    BlendOp: AC_SRC_OVER as u8,
                    BlendFlags: 0,
                    SourceConstantAlpha: 255,
                    AlphaFormat: AC_SRC_ALPHA as u8,
                };
                let _ = UpdateLayeredWindow(
                    self.hwnd,
                    Some(self.screen),
                    Some(&origin as *const POINT),
                    Some(&size as *const SIZE),
                    Some(self.memory),
                    Some(&source as *const POINT),
                    COLORREF(0),
                    Some(&blend as *const BLENDFUNCTION),
                    ULW_ALPHA,
                );
            }
        }

        /// Keeps the overlay's own thread answering the system.
        fn pump(&self) {
            unsafe {
                let mut message = MSG::default();
                while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
                    let _ = TranslateMessage(&message);
                    DispatchMessageW(&message);
                }
            }
        }
    }

    impl Drop for Overlay {
        fn drop(&mut self) {
            unsafe {
                let _ = DestroyWindow(self.hwnd);
                SelectObject(self.memory, self.old);
                let _ = DeleteObject(self.bitmap.into());
                let _ = DeleteDC(self.memory);
                ReleaseDC(None, self.screen);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn geometry() -> Geometry {
        Geometry {
            left: 100.0,
            top: 50.0,
            width: 1000.0,
            height: 700.0,
            button_centre: 640.0,
            button_top: 1040.0,
            button_width: 30.0,
        }
    }

    #[test]
    fn at_zero_every_row_is_where_the_window_is() {
        let g = geometry();
        for s in [0.0, 0.25, 0.5, 1.0] {
            let row = row_map(s, 0.0, &g);
            assert!((row.y - (g.top + s * g.height)).abs() < 1e-3);
            assert!((row.half - g.width / 2.0).abs() < 1e-3);
            assert!((row.centre - (g.left + g.width / 2.0)).abs() < 1e-3);
        }
    }

    #[test]
    fn at_one_the_whole_window_is_a_line_on_the_button() {
        let g = geometry();
        for s in [0.0, 0.3, 1.0] {
            let row = row_map(s, 1.0, &g);
            assert!((row.y - g.button_top).abs() < 1e-3);
            assert!((row.half - g.button_width / 2.0).abs() < 1e-3);
            assert!((row.centre - g.button_centre).abs() < 1e-3);
        }
    }

    #[test]
    fn rows_never_cross_each_other_on_the_way() {
        let g = geometry();
        for step in 0..=100 {
            let q = step as f32 / 100.0;
            let mut last = f32::MIN;
            for row in 0..=200 {
                let y = row_map(row as f32 / 200.0, q, &g).y;
                assert!(y >= last - 1e-3, "rows crossed at q={q}");
                last = y;
            }
        }
    }

    #[test]
    fn the_bottom_of_the_window_leads() {
        let g = geometry();
        let q = 0.4;
        let top = row_map(0.0, q, &g);
        let bottom = row_map(1.0, q, &g);
        let top_gone = (top.y - g.top) / (g.button_top - g.top);
        let bottom_gone = (bottom.y - (g.top + g.height)) / (g.button_top - (g.top + g.height));
        assert!(bottom_gone > top_gone, "the bottom should be further along");
    }

    #[test]
    fn a_frame_has_no_holes_between_the_top_and_bottom_rows() {
        let g = geometry();
        let (w, h) = (40_usize, 30_usize);
        let src = vec![0xFF11_2233_u32; w * h];
        let (ow, oh) = (1200_usize, 1100_usize);
        let mut out = vec![0_u32; ow * oh];
        render(&src, w, h, &g, 0.0, &mut out, ow, oh, 0.0, 0.0);
        // Every output row inside the window is filled, the centre pixel at least.
        for y in 60..740 {
            assert_eq!(out[y * ow + 600], 0xFF11_2233, "hole at row {y}");
        }
        // And nothing outside it.
        assert_eq!(out[10 * ow + 600], 0);
    }

    #[test]
    fn a_collapsed_frame_stays_inside_its_buffer() {
        let g = geometry();
        let src = vec![0xFFFF_FFFF_u32; 20 * 20];
        let mut out = vec![0_u32; 1200 * 1100];
        for q in [0.2, 0.6, 1.0] {
            render(&src, 20, 20, &g, q, &mut out, 1200, 1100, 0.0, 0.0);
        }
    }
}
