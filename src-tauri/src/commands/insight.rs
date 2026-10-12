use std::collections::HashMap;
use std::sync::{Arc, LazyLock};

use parking_lot::Mutex;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Webview};

use crate::state::browser_state::BrowserState;
use crate::state::tab_state::tab_webview_label;

fn tab_webview(app: &AppHandle, id: &str) -> Result<tauri::Webview, String> {
    app.get_webview(&tab_webview_label(id))
        .ok_or_else(|| "tab webview not found".to_string())
}

/// Opens/closes the Insight panel's *docking* — reserves `size` pixels on
/// the `side` it is docked to (see `commands::tabs::content_size`) so the
/// page being inspected stays visible and interactive next to the panel.
/// Called again whenever the panel is moved to another edge or resized.
/// Chrome-side layout only: what the panel inspects is driven separately,
/// through the DevTools Protocol commands below.
#[tauri::command]
pub fn set_insight_panel_open(
    app: AppHandle,
    webview: tauri::Webview,
    open: bool,
    side: Option<crate::state::browser_state::DockSide>,
    size: Option<f64>,
) -> Result<(), String> {
    use crate::state::browser_state::{DockSide, InsightDock};
    let window = crate::browser_window::of_webview(&webview);
    {
        let state = app.state::<BrowserState>();
        let mut docks = state.insight_docks.lock();
        if open {
            let size = size.filter(|s| s.is_finite()).unwrap_or(440.0).clamp(160.0, 4000.0);
            docks.insert(
                window.clone(),
                InsightDock { side: side.unwrap_or(DockSide::Right), size },
            );
        } else {
            docks.remove(&window);
        }
    }
    super::tabs::reposition_window(&app, &window)
}

// ---- the DevTools Protocol bridge ----------------------------------------
//
// The developer tools are a client of the same protocol Chrome's own
// DevTools speak, reached through WebView2's `CallDevToolsProtocolMethod`
// and `GetDevToolsProtocolEventReceiver` on the tab's page. Rust stays a
// thin pipe: the chrome sends methods and names the events it wants, and
// the protocol's own JSON goes back and forth untouched. Nothing is
// injected into the page, so a site sees no trace of being inspected beyond
// what Chrome's DevTools would leave.
//
// Only the browser's own chrome can reach these commands (capability
// `default`); a page cannot drive its own inspector.

/// How long a method may take before the call gives up. Long enough for a
/// big `DOM.getDocument` or a response body; heap snapshots have their own.
const CDP_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);

/// Calls one DevTools Protocol method on the tab's page and returns its
/// result object. A protocol error comes back as `Err` with its message.
#[tauri::command]
pub async fn cdp_send(
    app: AppHandle,
    id: String,
    method: String,
    params: Option<Value>,
) -> Result<Value, String> {
    call(&app, &id, &method, params.unwrap_or_else(|| json!({})), CDP_TIMEOUT).await
}

async fn call(
    app: &AppHandle,
    id: &str,
    method: &str,
    params: Value,
    timeout: std::time::Duration,
) -> Result<Value, String> {
    let webview = tab_webview(app, id)?;
    let (tx, rx) = tokio::sync::oneshot::channel::<Result<String, String>>();
    platform::call(&webview, method.to_string(), params.to_string(), tx)?;
    let reply = tokio::time::timeout(timeout, rx)
        .await
        .map_err(|_| format!("{method}: the page did not answer in time"))?
        .map_err(|_| "the page closed".to_string())?;
    match reply {
        Ok(json) => serde_json::from_str(&json).map_err(|e| e.to_string()),
        Err(json) => Err(serde_json::from_str::<Value>(&json)
            .ok()
            .and_then(|v| v["message"].as_str().map(str::to_string))
            .unwrap_or(json)),
    }
}

/// Protocol events waiting to be sent to the chrome, per tab. Events arrive
/// in bursts — a page load is hundreds of network and script events in a
/// few milliseconds — and go out together, one IPC message per burst.
static QUEUE: LazyLock<Mutex<HashMap<String, Vec<Value>>>> = LazyLock::new(Default::default);
const FLUSH_DELAY: std::time::Duration = std::time::Duration::from_millis(16);

fn enqueue(app: &AppHandle, id: &str, method: &str, params: &str) {
    let params: Value = serde_json::from_str(params).unwrap_or(Value::Null);
    let first = {
        let mut queue = QUEUE.lock();
        let pending = queue.entry(id.to_string()).or_default();
        pending.push(json!({ "method": method, "params": params }));
        pending.len() == 1
    };
    if first {
        let app = app.clone();
        let id = id.to_string();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(FLUSH_DELAY).await;
            let events = QUEUE.lock().remove(&id).unwrap_or_default();
            if !events.is_empty() {
                crate::browser_window::emit_to_tab_window(
                    &app,
                    &id,
                    "cdp-events",
                    json!({ "id": id, "events": events }),
                );
            }
        });
    }
}

/// Starts forwarding the named protocol events of the tab's page to the
/// chrome, as `cdp-events`. Replaces whatever this tab was forwarding
/// before. Also marks the tab as inspected, which is what makes the ad
/// blocker report the requests it stops (`devtools-blocked-request`) — the
/// protocol itself sees those as ordinary, empty responses.
#[tauri::command]
pub fn cdp_listen(app: AppHandle, id: String, events: Vec<String>) -> Result<(), String> {
    let webview = tab_webview(&app, &id)?;
    app.state::<BrowserState>().insight_enabled_tabs.lock().insert(id.clone());
    let sink_app = app.clone();
    let sink_id = id.clone();
    platform::listen(&webview, id, events, move |method, params| {
        enqueue(&sink_app, &sink_id, method, params)
    })
}

/// Stops everything `cdp_listen` started for the tab.
#[tauri::command]
pub fn cdp_unlisten(app: AppHandle, id: String) -> Result<(), String> {
    forget_tab(&app, &id);
    Ok(())
}

/// Drops the tab's event subscriptions — also called when a tab closes, so
/// the receivers do not outlive their page.
pub fn forget_tab(app: &AppHandle, id: &str) {
    app.state::<BrowserState>().insight_enabled_tabs.lock().remove(id);
    QUEUE.lock().remove(id);
    let id = id.to_string();
    let _ = app.run_on_main_thread(move || platform::unsubscribe(&id));
}

/// Takes a heap snapshot of the tab's page and returns its summary (see
/// `crate::insight`). The snapshot itself never leaves this process.
#[tauri::command]
pub async fn insight_heap_snapshot(
    app: AppHandle,
    id: String,
) -> Result<crate::insight::HeapSummary, String> {
    let webview = tab_webview(&app, &id)?;
    let buffer = Arc::new(Mutex::new(String::new()));
    let sink = buffer.clone();
    let key = format!("{id}#heap");
    platform::listen(
        &webview,
        key.clone(),
        vec!["HeapProfiler.addHeapSnapshotChunk".to_string()],
        move |_, params| {
            if let Ok(Value::Object(chunk)) = serde_json::from_str::<Value>(params) {
                if let Some(text) = chunk.get("chunk").and_then(Value::as_str) {
                    sink.lock().push_str(text);
                }
            }
        },
    )?;
    let taken = async {
        call(&app, &id, "HeapProfiler.enable", json!({}), CDP_TIMEOUT).await?;
        // Chunks arrive as events ahead of the method's own answer, so by
        // the time this returns the buffer is complete.
        call(
            &app,
            &id,
            "HeapProfiler.takeHeapSnapshot",
            json!({ "reportProgress": false }),
            std::time::Duration::from_secs(600),
        )
        .await
    }
    .await;
    let _ = app.run_on_main_thread(move || platform::unsubscribe(&key));
    taken?;
    let json = std::mem::take(&mut *buffer.lock());
    tauri::async_runtime::spawn_blocking(move || crate::insight::summarize(&json))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(windows)]
mod platform {
    use std::cell::RefCell;
    use std::collections::HashMap;

    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2DevToolsProtocolEventReceiver;
    use webview2_com::{
        take_pwstr, CallDevToolsProtocolMethodCompletedHandler,
        DevToolsProtocolEventReceivedEventHandler,
    };
    use windows::core::{HSTRING, PWSTR};

    type Subscriptions = Vec<(ICoreWebView2DevToolsProtocolEventReceiver, i64)>;

    thread_local! {
        /// Event subscriptions per key (a tab id, or a tab id with a suffix
        /// for a one-off like a heap snapshot). WebView2's objects live on
        /// the UI thread, and so does this.
        static SUBSCRIPTIONS: RefCell<HashMap<String, Subscriptions>> = RefCell::new(HashMap::new());
    }

    pub fn call(
        webview: &tauri::Webview,
        method: String,
        params: String,
        reply: tokio::sync::oneshot::Sender<Result<String, String>>,
    ) -> Result<(), String> {
        webview
            .with_webview(move |platform_webview| unsafe {
                let slot = std::sync::Arc::new(std::sync::Mutex::new(Some(reply)));
                let send = move |value: Result<String, String>| {
                    if let Some(tx) = slot.lock().ok().and_then(|mut slot| slot.take()) {
                        let _ = tx.send(value);
                    }
                };
                let core = match platform_webview.controller().CoreWebView2() {
                    Ok(core) => core,
                    Err(e) => return send(Err(e.to_string())),
                };
                let on_done = send.clone();
                let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                    move |result, json| {
                        on_done(if result.is_ok() { Ok(json) } else { Err(json) });
                        Ok(())
                    },
                ));
                if let Err(e) = core.CallDevToolsProtocolMethod(
                    &HSTRING::from(method),
                    &HSTRING::from(params),
                    &handler,
                ) {
                    send(Err(e.to_string()));
                }
            })
            .map_err(|e| e.to_string())
    }

    pub fn listen<F>(
        webview: &tauri::Webview,
        key: String,
        events: Vec<String>,
        sink: F,
    ) -> Result<(), String>
    where
        F: Fn(&str, &str) + Clone + Send + 'static,
    {
        webview
            .with_webview(move |platform_webview| unsafe {
                unsubscribe(&key);
                let Ok(core) = platform_webview.controller().CoreWebView2() else {
                    return;
                };
                let mut subscriptions = Vec::with_capacity(events.len());
                for name in events {
                    let Ok(receiver) =
                        core.GetDevToolsProtocolEventReceiver(&HSTRING::from(name.as_str()))
                    else {
                        continue;
                    };
                    let sink = sink.clone();
                    let handler = DevToolsProtocolEventReceivedEventHandler::create(Box::new(
                        move |_sender, args| {
                            let Some(args) = args else { return Ok(()) };
                            let mut json = PWSTR::null();
                            if args.ParameterObjectAsJson(&mut json).is_ok() {
                                sink(&name, &take_pwstr(json));
                            }
                            Ok(())
                        },
                    ));
                    let mut token = 0i64;
                    if receiver.add_DevToolsProtocolEventReceived(&handler, &mut token).is_ok() {
                        subscriptions.push((receiver, token));
                    }
                }
                SUBSCRIPTIONS.with(|all| all.borrow_mut().insert(key, subscriptions));
            })
            .map_err(|e| e.to_string())
    }

    /// Must run on the UI thread, like everything else here.
    pub fn unsubscribe(key: &str) {
        let removed = SUBSCRIPTIONS.with(|all| all.borrow_mut().remove(key));
        for (receiver, token) in removed.into_iter().flatten() {
            let _ = unsafe { receiver.remove_DevToolsProtocolEventReceived(token) };
        }
    }
}

#[cfg(not(windows))]
mod platform {
    pub fn call(
        _webview: &tauri::Webview,
        _method: String,
        _params: String,
        _reply: tokio::sync::oneshot::Sender<Result<String, String>>,
    ) -> Result<(), String> {
        Err("developer tools need WebView2".into())
    }

    pub fn listen<F>(_: &tauri::Webview, _: String, _: Vec<String>, _: F) -> Result<(), String>
    where
        F: Fn(&str, &str) + Clone + Send + 'static,
    {
        Err("developer tools need WebView2".into())
    }

    pub fn unsubscribe(_key: &str) {}
}

// ---- the engine's own DevTools -------------------------------------------

/// Opens the engine's own DevTools for the tab in a window of its own.
#[tauri::command]
pub fn insight_open_devtools(app: AppHandle, id: String) -> Result<(), String> {
    tab_webview(&app, &id)?.open_devtools();
    Ok(())
}

// ---- resizing the docked panel -------------------------------------------

static RESIZING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Starts resizing the calling window's Insight panel, following the pointer
/// until the mouse button is let go.
///
/// Followed from here rather than from pointer events in the chrome: the
/// panel's edge borders the page, and the page is a separate native window —
/// the moment the pointer crosses onto it the chrome hears nothing more, so
/// a drag that widened the panel stopped dead under the cursor. The system
/// cursor and button state have no such boundary. Each new size is applied
/// straight away and announced as `insight-dock-resized` for the chrome to
/// redraw the panel at.
#[tauri::command]
pub fn insight_start_resize(app: AppHandle, webview: Webview) -> Result<(), String> {
    use std::sync::atomic::Ordering;
    if RESIZING.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let label = crate::browser_window::of_webview(&webview);
    std::thread::spawn(move || {
        #[cfg(windows)]
        follow_resize(&app, &label);
        #[cfg(not(windows))]
        let _ = (&app, &label);
        RESIZING.store(false, Ordering::SeqCst);
    });
    Ok(())
}

#[cfg(windows)]
fn follow_resize(app: &AppHandle, label: &str) {
    use crate::state::browser_state::DockSide;
    use tauri::Emitter;
    use windows::Win32::Foundation::{HWND, POINT};
    use windows::Win32::Graphics::Gdi::ScreenToClient;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;

    let Some(window) = app.get_window(label) else { return };
    let Ok(hwnd) = window.hwnd() else { return };
    let scale = window.scale_factor().unwrap_or(1.0);
    let mut last = f64::NAN;
    loop {
        let held = (unsafe { GetAsyncKeyState(VK_LBUTTON.0 as i32) } as u16) & 0x8000 != 0;
        if !held {
            break;
        }
        let mut point = POINT::default();
        if unsafe { GetCursorPos(&mut point) }.is_ok() {
            let _ = unsafe { ScreenToClient(HWND(hwnd.0), &mut point) };
            let (x, y) = (point.x as f64 / scale, point.y as f64 / scale);
            let Ok(inner) = window.inner_size() else { break };
            let inner = inner.to_logical::<f64>(scale);
            let Some(dock) = app.state::<BrowserState>().insight_docks.lock().get(label).copied() else {
                break;
            };
            let (top, origin) = super::tabs::current_metrics(app, label);
            let (wanted, min, max) = match dock.side {
                DockSide::Right => (inner.width - x, 240.0, inner.width * 0.8),
                // The content area's left edge includes the panel itself;
                // what is left of it is the vertical tab list, if any.
                DockSide::Left => (x - (origin - dock.size), 240.0, inner.width * 0.8),
                DockSide::Bottom => (inner.height - y, 120.0, (inner.height - top) * 0.85),
            };
            let size = wanted.clamp(min, max.max(min)).round();
            if last.is_nan() || (size - last).abs() >= 1.0 {
                last = size;
                if let Some(entry) = app.state::<BrowserState>().insight_docks.lock().get_mut(label) {
                    entry.size = size;
                }
                let _ = super::tabs::reposition_window(app, label);
                let _ = app.emit_to(label, "insight-dock-resized", size);
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(16));
    }
    if !last.is_nan() {
        let _ = app.emit_to(label, "insight-dock-resize-end", last);
    }
}
