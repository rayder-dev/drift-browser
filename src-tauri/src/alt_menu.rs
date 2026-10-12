//! Stops a lone Alt press putting the browser window into menu mode.
//!
//! Windows answers a tap of Alt with `WM_SYSCOMMAND`/`SC_KEYMENU`, and the
//! default handling enters a modal menu loop meant for a window's menu bar.
//! This window draws its own title bar and has no menu bar to enter, but the
//! loop still ran -- and while it did, work the browser queues for the main
//! thread (creating a tab's webview, for one) waited on it: in testing, a tab
//! asked for after an Alt tap did not appear. Nothing is lost by refusing the
//! loop: there is no menu to open. Alt+Space, which opens the window's system
//! menu (move, size, close), arrives as `SC_KEYMENU` with the space key in
//! `lParam` and is left alone.

#[cfg(windows)]
pub fn install(window: &tauri::Window) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::SetWindowSubclass;

    let Ok(handle) = window.hwnd() else { return };
    let hwnd = HWND(handle.0);
    let installed = unsafe { SetWindowSubclass(hwnd, Some(proc), SUBCLASS_ID, 0) };
    if !installed.as_bool() {
        log::warn!("could not intercept Alt menu mode");
    }
}

#[cfg(not(windows))]
pub fn install(_window: &tauri::Window) {}

#[cfg(windows)]
const SUBCLASS_ID: usize = 0x4472_6641;

/// `SC_KEYMENU`, and the lParam an Alt tap on its own carries (no key).
#[cfg(windows)]
fn is_bare_alt_menu(wparam: usize, lparam: isize) -> bool {
    const SC_KEYMENU: usize = 0xF100;
    (wparam & 0xFFF0) == SC_KEYMENU && lparam == 0
}

#[cfg(windows)]
unsafe extern "system" fn proc(
    hwnd: windows::Win32::Foundation::HWND,
    message: u32,
    wparam: windows::Win32::Foundation::WPARAM,
    lparam: windows::Win32::Foundation::LPARAM,
    _id: usize,
    _data: usize,
) -> windows::Win32::Foundation::LRESULT {
    use windows::Win32::UI::Shell::DefSubclassProc;
    use windows::Win32::UI::WindowsAndMessaging::WM_SYSCOMMAND;

    if message == WM_SYSCOMMAND && is_bare_alt_menu(wparam.0, lparam.0) {
        return windows::Win32::Foundation::LRESULT(0);
    }
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn a_bare_alt_tap_is_refused_but_alt_space_is_not() {
        assert!(is_bare_alt_menu(0xF100, 0));
        assert!(is_bare_alt_menu(0xF102, 0), "low bits are reserved by Windows");
        assert!(!is_bare_alt_menu(0xF100, ' ' as isize), "Alt+Space opens the system menu");
        assert!(!is_bare_alt_menu(0xF060, 0), "SC_CLOSE is untouched");
    }
}
