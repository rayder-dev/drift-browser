//! A page's own dialogs — `alert`, `confirm`, `prompt`, "Leave this site?"
//! and an HTTP sign-in — asked by the browser itself.
//!
//! Left to the engine, each of these is a window of its own drawn in
//! another browser's style. Here the engine is told not to draw them, the
//! page is held where it is (a deferral), the chrome is asked
//! (`page-dialog`), and its answer (`answer_page_dialog`) is handed back to
//! the page.

use tauri::AppHandle;

#[cfg(windows)]
mod imp {
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicU64, Ordering};

    use serde_json::json;
    use tauri::AppHandle;
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::{take_pwstr, BasicAuthenticationRequestedEventHandler, ScriptDialogOpeningEventHandler};
    use windows::core::{Interface, HSTRING, PWSTR};

    enum Pending {
        Script(ICoreWebView2ScriptDialogOpeningEventArgs, ICoreWebView2Deferral),
        Auth(ICoreWebView2BasicAuthenticationRequestedEventArgs, ICoreWebView2Deferral),
    }

    thread_local! {
        /// Dialogs waiting for an answer. WebView2's objects belong to the
        /// UI thread, and so does this.
        static PENDING: RefCell<HashMap<u64, Pending>> = RefCell::new(HashMap::new());
    }
    static NEXT_ID: AtomicU64 = AtomicU64::new(1);

    fn read(get: impl FnOnce(*mut PWSTR) -> windows::core::Result<()>) -> String {
        let mut value = PWSTR::null();
        if get(&mut value).is_ok() {
            take_pwstr(value)
        } else {
            String::new()
        }
    }

    pub fn install(webview2: &ICoreWebView2, app: AppHandle, tab_id: String) {
        if let Ok(settings) = unsafe { webview2.Settings() } {
            let _ = unsafe { settings.SetAreDefaultScriptDialogsEnabled(false) };
        }

        let (script_app, script_tab) = (app.clone(), tab_id.clone());
        let script = ScriptDialogOpeningEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let Ok(deferral) = (unsafe { args.GetDeferral() }) else { return Ok(()) };
            let mut kind = COREWEBVIEW2_SCRIPT_DIALOG_KIND_ALERT;
            let _ = unsafe { args.Kind(&mut kind) };
            let kind = match kind {
                COREWEBVIEW2_SCRIPT_DIALOG_KIND_CONFIRM => "confirm",
                COREWEBVIEW2_SCRIPT_DIALOG_KIND_PROMPT => "prompt",
                COREWEBVIEW2_SCRIPT_DIALOG_KIND_BEFOREUNLOAD => "beforeunload",
                _ => "alert",
            };
            let message = read(|p| unsafe { args.Message(p) });
            let default_text = read(|p| unsafe { args.DefaultText(p) });
            let url = read(|p| unsafe { args.Uri(p) });
            let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
            PENDING.with(|p| p.borrow_mut().insert(id, Pending::Script(args, deferral)));
            crate::browser_window::emit_to_tab_window(
                &script_app,
                &script_tab,
                "page-dialog",
                json!({ "id": id, "tabId": script_tab, "kind": kind, "message": message, "defaultText": default_text, "url": url }),
            );
            Ok(())
        }));
        let mut token = 0i64;
        let _ = unsafe { webview2.add_ScriptDialogOpening(&script, &mut token) };

        let Ok(webview2_10) = webview2.cast::<ICoreWebView2_10>() else { return };
        let auth = BasicAuthenticationRequestedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let Ok(deferral) = (unsafe { args.GetDeferral() }) else { return Ok(()) };
            let url = read(|p| unsafe { args.Uri(p) });
            let challenge = read(|p| unsafe { args.Challenge(p) });
            let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
            PENDING.with(|p| p.borrow_mut().insert(id, Pending::Auth(args, deferral)));
            crate::browser_window::emit_to_tab_window(
                &app,
                &tab_id,
                "page-dialog",
                json!({ "id": id, "tabId": tab_id, "kind": "auth", "message": challenge, "defaultText": "", "url": url }),
            );
            Ok(())
        }));
        let mut auth_token = 0i64;
        let _ = unsafe { webview2_10.add_BasicAuthenticationRequested(&auth, &mut auth_token) };
    }

    /// Hands the person's answer back to the page that asked. Must run on
    /// the UI thread.
    pub fn answer(id: u64, accept: bool, text: Option<String>, username: Option<String>, password: Option<String>) {
        let Some(pending) = PENDING.with(|p| p.borrow_mut().remove(&id)) else { return };
        match pending {
            Pending::Script(args, deferral) => unsafe {
                if accept {
                    if let Some(text) = text {
                        let _ = args.SetResultText(&HSTRING::from(text));
                    }
                    let _ = args.Accept();
                }
                let _ = deferral.Complete();
            },
            Pending::Auth(args, deferral) => unsafe {
                if accept {
                    if let Ok(response) = args.Response() {
                        let _ = response.SetUserName(&HSTRING::from(username.unwrap_or_default()));
                        let _ = response.SetPassword(&HSTRING::from(password.unwrap_or_default()));
                    }
                } else {
                    let _ = args.SetCancel(true);
                }
                let _ = deferral.Complete();
            },
        }
    }
}

#[cfg(windows)]
pub use imp::install;

/// The chrome's answer to a `page-dialog`: `accept` is OK / Leave / Sign in;
/// `text` is what was typed into a `prompt`; `username` and `password` are
/// for a sign-in.
#[tauri::command]
pub fn answer_page_dialog(
    app: AppHandle,
    id: u64,
    accept: bool,
    text: Option<String>,
    username: Option<String>,
    password: Option<String>,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        app.run_on_main_thread(move || imp::answer(id, accept, text, username, password))
            .map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = (app, id, accept, text, username, password);
        Ok(())
    }
}
