//! Links, text and files dropped onto the browser's own interface: onto a
//! tab, the tab strip or the address bar, as in every browser.
//!
//! The engine hands a drop to whatever drop target is registered on its
//! window. The one Tauri puts there understands files only, and refuses
//! everything else — a link dragged out of a page could not be dropped
//! anywhere in the interface. This replaces it on the chrome's own webview
//! (pages keep theirs) and tells the chrome what arrived and where:
//!
//! * `chrome-drag` `{ phase: "over" | "leave", x, y }` while something
//!   is held over the interface, for highlighting the target;
//! * `chrome-drop` `{ x, y, files, url, text }` when it is let go.
//!
//! Coordinates are the chrome webview's own physical pixels. Dropped files
//! become `file:` addresses the browser will open (see
//! `url_policy::permit_dropped_file`); no other `file:` address is.

#[cfg(windows)]
mod imp {
    use std::cell::Cell;
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;

    use serde_json::json;
    use tauri::{AppHandle, Emitter};
    use windows::core::{implement, BOOL, HSTRING};
    use windows::Win32::Foundation::{HWND, LPARAM, POINT, POINTL};
    use windows::Win32::Graphics::Gdi::ScreenToClient;
    use windows::Win32::System::Com::{IDataObject, DVASPECT_CONTENT, FORMATETC, TYMED_HGLOBAL};
    use windows::Win32::System::DataExchange::RegisterClipboardFormatW;
    use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
    use windows::Win32::System::Ole::{
        IDropTarget, IDropTarget_Impl, RegisterDragDrop, ReleaseStgMedium, RevokeDragDrop, CF_HDROP,
        CF_UNICODETEXT, DROPEFFECT, DROPEFFECT_COPY, DROPEFFECT_LINK, DROPEFFECT_NONE,
    };
    use windows::Win32::System::SystemServices::MODIFIERKEYS_FLAGS;
    use windows::Win32::UI::Shell::{DragQueryFileW, HDROP};
    use windows::Win32::UI::WindowsAndMessaging::EnumChildWindows;

    /// What was dragged in.
    #[derive(Default)]
    struct Dropped {
        files: Vec<String>,
        url: Option<String>,
        text: Option<String>,
    }

    impl Dropped {
        fn is_empty(&self) -> bool {
            self.files.is_empty() && self.url.is_none() && self.text.is_none()
        }
    }

    fn format(cf: u16) -> FORMATETC {
        FORMATETC {
            cfFormat: cf,
            ptd: std::ptr::null_mut(),
            dwAspect: DVASPECT_CONTENT.0,
            lindex: -1,
            tymed: TYMED_HGLOBAL.0 as u32,
        }
    }

    /// A UTF-16 string held in `cf`, if the data carries one.
    unsafe fn wide_string(data: &IDataObject, cf: u16) -> Option<String> {
        let mut medium = data.GetData(&format(cf)).ok()?;
        let global = medium.u.hGlobal;
        let ptr = GlobalLock(global) as *const u16;
        let text = if ptr.is_null() {
            None
        } else {
            let max = GlobalSize(global) / 2;
            let len = (0..max).take_while(|&i| *ptr.add(i) != 0).count();
            let text = String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len));
            let _ = GlobalUnlock(global);
            Some(text)
        };
        ReleaseStgMedium(&mut medium);
        text.map(|t| t.trim().to_string()).filter(|t| !t.is_empty())
    }

    unsafe fn files(data: &IDataObject) -> Vec<String> {
        let Ok(mut medium) = data.GetData(&format(CF_HDROP.0)) else {
            return Vec::new();
        };
        let hdrop = HDROP(medium.u.hGlobal.0 as _);
        let count = DragQueryFileW(hdrop, u32::MAX, None);
        let mut files = Vec::new();
        for i in 0..count {
            let len = DragQueryFileW(hdrop, i, None) as usize;
            let mut buf = vec![0u16; len + 1];
            DragQueryFileW(hdrop, i, Some(&mut buf));
            let path = std::path::PathBuf::from(OsString::from_wide(&buf[..len]));
            if path.is_file() {
                if let Ok(url) = tauri::Url::from_file_path(&path) {
                    files.push(url.to_string());
                }
            }
        }
        ReleaseStgMedium(&mut medium);
        files
    }

    unsafe fn read(data: &IDataObject) -> Dropped {
        let files = files(data);
        if !files.is_empty() {
            return Dropped { files, ..Default::default() };
        }
        // A link dragged out of a page carries its address in this format;
        // its plain text is then the link's words, not where it goes.
        let url_format = RegisterClipboardFormatW(&HSTRING::from("UniformResourceLocatorW")) as u16;
        let url = if url_format != 0 { wide_string(data, url_format) } else { None };
        let text = wide_string(data, CF_UNICODETEXT.0);
        Dropped { files: Vec::new(), url, text }
    }

    #[implement(IDropTarget)]
    struct ChromeDropTarget {
        hwnd: HWND,
        app: AppHandle,
        window: String,
        accepted: Cell<bool>,
        last: Cell<(i32, i32)>,
    }

    impl ChromeDropTarget {
        fn client(&self, pt: &POINTL) -> (i32, i32) {
            let mut point = POINT { x: pt.x, y: pt.y };
            let _ = unsafe { ScreenToClient(self.hwnd, &mut point) };
            (point.x, point.y)
        }

        fn emit(&self, event: &str, payload: serde_json::Value) {
            let _ = self.app.emit_to(self.window.as_str(), event, payload);
        }

        fn effect(&self) -> DROPEFFECT {
            if self.accepted.get() {
                DROPEFFECT_COPY | DROPEFFECT_LINK
            } else {
                DROPEFFECT_NONE
            }
        }
    }

    #[allow(non_snake_case)]
    impl IDropTarget_Impl for ChromeDropTarget_Impl {
        fn DragEnter(
            &self,
            data: windows::core::Ref<'_, IDataObject>,
            _keys: MODIFIERKEYS_FLAGS,
            pt: &POINTL,
            effect: *mut DROPEFFECT,
        ) -> windows::core::Result<()> {
            let accepted = data.as_ref().is_some_and(|data| !unsafe { read(data) }.is_empty());
            self.accepted.set(accepted);
            if accepted {
                let (x, y) = self.client(pt);
                self.last.set((x, y));
                self.emit("chrome-drag", json!({ "phase": "over", "x": x, "y": y }));
            }
            unsafe { *effect = self.effect() };
            Ok(())
        }

        fn DragOver(&self, _keys: MODIFIERKEYS_FLAGS, pt: &POINTL, effect: *mut DROPEFFECT) -> windows::core::Result<()> {
            if self.accepted.get() {
                let (x, y) = self.client(pt);
                // Called continuously while the pointer rests; only a move
                // is worth telling the chrome about.
                if self.last.get() != (x, y) {
                    self.last.set((x, y));
                    self.emit("chrome-drag", json!({ "phase": "over", "x": x, "y": y }));
                }
            }
            unsafe { *effect = self.effect() };
            Ok(())
        }

        fn DragLeave(&self) -> windows::core::Result<()> {
            if self.accepted.replace(false) {
                self.emit("chrome-drag", json!({ "phase": "leave", "x": 0, "y": 0 }));
            }
            Ok(())
        }

        fn Drop(
            &self,
            data: windows::core::Ref<'_, IDataObject>,
            _keys: MODIFIERKEYS_FLAGS,
            pt: &POINTL,
            effect: *mut DROPEFFECT,
        ) -> windows::core::Result<()> {
            let accepted = self.accepted.replace(false);
            let dropped = match data.as_ref() {
                Some(data) if accepted => unsafe { read(data) },
                _ => Dropped::default(),
            };
            unsafe { *effect = if dropped.is_empty() { DROPEFFECT_NONE } else { DROPEFFECT_COPY } };
            self.emit("chrome-drag", json!({ "phase": "leave", "x": 0, "y": 0 }));
            if dropped.is_empty() {
                return Ok(());
            }
            for file in &dropped.files {
                crate::url_policy::permit_dropped_file(file);
            }
            let (x, y) = self.client(pt);
            self.emit(
                "chrome-drop",
                json!({ "x": x, "y": y, "files": dropped.files, "url": dropped.url, "text": dropped.text }),
            );
            Ok(())
        }
    }

    /// Puts the browser's drop target on every window the chrome webview
    /// `webview` is drawn in, in place of the one already there.
    pub fn install(webview: &tauri::Webview) {
        use tauri::Manager;
        let app = webview.app_handle().clone();
        let window = crate::browser_window::of_webview(webview);
        let _ = webview.with_webview(move |platform| unsafe {
            let mut parent = HWND::default();
            if platform.controller().ParentWindow(&mut parent).is_err() {
                return;
            }
            let mut register = |hwnd: HWND| {
                let target: IDropTarget = ChromeDropTarget {
                    hwnd,
                    app: app.clone(),
                    window: window.clone(),
                    accepted: Cell::new(false),
                    last: Cell::new((i32::MIN, i32::MIN)),
                }
                .into();
                // The system keeps its own reference while registered.
                let _ = RevokeDragDrop(hwnd);
                let _ = RegisterDragDrop(hwnd, &target);
            };
            let mut callback: &mut dyn FnMut(HWND) = &mut register;
            unsafe extern "system" fn each(hwnd: HWND, lparam: LPARAM) -> BOOL {
                let callback = &mut *(lparam.0 as *mut &mut dyn FnMut(HWND));
                callback(hwnd);
                true.into()
            }
            let _ = EnumChildWindows(Some(parent), Some(each), LPARAM(&mut callback as *mut _ as isize));
        });
    }
}

#[cfg(windows)]
pub use imp::install;
