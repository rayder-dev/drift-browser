use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use parking_lot::Mutex;
use serde_json::json;
use std::collections::HashMap;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use webview2_com::CapturePreviewCompletedHandler;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG,
};
use windows::Win32::Foundation::HGLOBAL;
use windows::Win32::System::Com::IStream;
use windows::Win32::System::Com::StructuredStorage::{CreateStreamOnHGlobal, GetHGlobalFromStream};
use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};

/// Shortest gap between two thumbnail captures of the same tab. Previews
/// are a small hover affordance; refreshing one more often than this is
/// invisible to the user and pure cost.
const MIN_CAPTURE_INTERVAL: Duration = Duration::from_millis(1000);

/// How long a reservation may stand before it is assumed lost.
///
/// `finish` is called on both paths this module controls — the completion
/// handler and the failure to start — but there is a third way a capture
/// ends that it cannot see: the webview being torn down underneath it, with
/// the handler released without ever running. Suspension does exactly that,
/// deliberately (see `suspend_tab_impl`: capture, settle briefly, close),
/// and the record survives the resume because the tab keeps its id. Without
/// an expiry that tab's preview would then be frozen for the rest of the
/// session. Long enough that a slow capture is never cut off, short enough
/// that nobody waits it out.
const CAPTURE_TIMEOUT: Duration = Duration::from_secs(10);

/// Admission control for `CapturePreview`.
///
/// Captures are issued from four independent places (every page load, every
/// tab switch, every suspend, and explicit preview requests) with nothing
/// previously coordinating them. A page that redirects or auto-refreshes in
/// a loop therefore issued back-to-back captures, each allocating its own
/// COM `IStream` and JPEG encode, with no upper bound and no benefit — and
/// with many tabs open that added up to real, continuous CPU and memory
/// churn for images nobody was looking at.
///
/// Two rules, both per tab: never more than one capture in flight, and
/// never more often than `MIN_CAPTURE_INTERVAL`. Dropping a capture is
/// always safe — the previous thumbnail simply stays up a little longer.
#[derive(Default)]
pub struct CaptureGate {
    tabs: Mutex<HashMap<String, CaptureRecord>>,
}

struct CaptureRecord {
    in_flight: bool,
    started_at: Instant,
}

impl CaptureGate {
    /// Reserves a capture slot for `id`, or returns false if one is already
    /// in flight or the last capture was too recent.
    pub fn try_begin(&self, id: &str) -> bool {
        let mut tabs = self.tabs.lock();
        match tabs.get_mut(id) {
            Some(record) => {
                let age = record.started_at.elapsed();
                if record.in_flight && age < CAPTURE_TIMEOUT {
                    return false;
                }
                if age < MIN_CAPTURE_INTERVAL {
                    return false;
                }
                record.in_flight = true;
                record.started_at = Instant::now();
                true
            }
            None => {
                tabs.insert(
                    id.to_string(),
                    CaptureRecord {
                        in_flight: true,
                        started_at: Instant::now(),
                    },
                );
                true
            }
        }
    }

    /// Releases the slot reserved by `try_begin`. Must be called on both the
    /// success and failure paths, or that tab never captures again.
    pub fn finish(&self, id: &str) {
        if let Some(record) = self.tabs.lock().get_mut(id) {
            record.in_flight = false;
        }
    }

    /// Drops a closed tab's record so the map doesn't grow for the lifetime
    /// of the window.
    pub fn forget(&self, id: &str) {
        self.tabs.lock().remove(id);
    }
}

/// Kicks off a native `ICoreWebView2::CapturePreview` and emits the result as
/// `tab-thumbnail { id, dataUrl }` once it completes.
///
/// Callers must have reserved a slot via [`CaptureGate::try_begin`]; this
/// releases it when the capture completes or fails to start.
///
/// This is fire-and-forget/non-blocking by design: `on_page_load` and
/// `switch_tab` (the call sites) run as WebView2 event callbacks already
/// executing on the app's main/STA thread. `webview2-com`'s
/// `wait_for_async_operation` helper (used elsewhere for synchronous COM
/// round-trips) pumps a *nested* Win32 message loop to await the result —
/// doing that from inside a callback that's itself running as part of that
/// same message loop deadlocks the whole app (confirmed: it froze all
/// input after the very first page load completed). Passing a plain
/// completion handler to `CapturePreview` instead lets the result arrive
/// later through the normal message loop, with no nested pump.
pub fn capture_and_emit(webview2: &ICoreWebView2, app: AppHandle, id: String) {
    let Ok(stream) = (unsafe { CreateStreamOnHGlobal(HGLOBAL::default(), true) }) else {
        log::warn!("could not allocate a capture stream for tab {id}");
        app.state::<CaptureGate>().finish(&id);
        return;
    };
    let stream_for_capture = stream.clone();

    let completed_id = id.clone();
    let app_for_failure = app.clone();
    let handler = CapturePreviewCompletedHandler::create(Box::new(move |_hresult| {
        if let Some(bytes) = read_stream_bytes(&stream) {
            let data_url = format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes));
            crate::browser_window::emit_to_tab_window(&app, &completed_id, "tab-thumbnail", json!({ "id": completed_id, "dataUrl": data_url }),
            );
        }
        app.state::<CaptureGate>().finish(&completed_id);
        Ok(())
    }));

    if let Err(e) = unsafe {
        webview2.CapturePreview(
            COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG,
            &stream_for_capture,
            &handler,
        )
    } {
        log::debug!("CapturePreview failed to start for tab {id}: {e}");
        app_for_failure.state::<CaptureGate>().finish(&id);
    }
}

pub(crate) fn read_stream_bytes(stream: &IStream) -> Option<Vec<u8>> {
    unsafe {
        let hglobal = GetHGlobalFromStream(stream).ok()?;
        let size = GlobalSize(hglobal);
        if size == 0 {
            return None;
        }
        let ptr = GlobalLock(hglobal);
        if ptr.is_null() {
            return None;
        }
        let bytes = std::slice::from_raw_parts(ptr as *const u8, size).to_vec();
        let _ = GlobalUnlock(hglobal);
        Some(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_capture_for_a_tab_is_admitted() {
        let gate = CaptureGate::default();
        assert!(gate.try_begin("1"));
    }

    /// The core of the fix: while a capture is outstanding, further
    /// requests for the same tab are dropped rather than queued.
    #[test]
    fn a_second_capture_is_refused_while_one_is_in_flight() {
        let gate = CaptureGate::default();
        assert!(gate.try_begin("1"));
        assert!(!gate.try_begin("1"), "two captures were admitted at once");
        assert!(!gate.try_begin("1"));
    }

    /// A redirect loop hammering page-load captures must not accumulate
    /// work — the exact scenario the audit called out.
    #[test]
    fn a_burst_of_requests_admits_exactly_one() {
        let gate = CaptureGate::default();
        let admitted = (0..500).filter(|_| gate.try_begin("1")).count();
        assert_eq!(admitted, 1, "burst admitted {admitted} captures");
    }

    #[test]
    fn different_tabs_do_not_block_each_other() {
        let gate = CaptureGate::default();
        assert!(gate.try_begin("1"));
        assert!(gate.try_begin("2"), "an unrelated tab was blocked");
    }

    /// Completing a capture must not immediately re-open the gate, or a
    /// fast-completing capture in a redirect loop would still spin.
    #[test]
    fn the_minimum_interval_still_applies_after_completion() {
        let gate = CaptureGate::default();
        assert!(gate.try_begin("1"));
        gate.finish("1");
        assert!(
            !gate.try_begin("1"),
            "capture re-admitted inside the minimum interval"
        );
    }

    #[test]
    fn a_tab_captures_again_once_the_interval_has_passed() {
        let gate = CaptureGate::default();
        assert!(gate.try_begin("1"));
        gate.finish("1");
        gate.tabs.lock().get_mut("1").unwrap().started_at =
            Instant::now() - MIN_CAPTURE_INTERVAL - Duration::from_millis(1);
        assert!(gate.try_begin("1"), "gate never re-opened");
    }

    /// An outstanding capture keeps the slot well past the minimum interval:
    /// a slow one must not be raced by a second, and `finish` is what says
    /// it is over.
    #[test]
    fn an_unfinished_capture_blocks_even_after_the_interval() {
        let gate = CaptureGate::default();
        assert!(gate.try_begin("1"));
        gate.tabs.lock().get_mut("1").unwrap().started_at =
            Instant::now() - MIN_CAPTURE_INTERVAL - Duration::from_millis(1);
        assert!(
            !gate.try_begin("1"),
            "an in-flight capture was superseded by a second one"
        );
        gate.finish("1");
        assert!(gate.try_begin("1"));
    }

    /// The one way a capture ends that this gate cannot be told about: the
    /// webview destroyed under it, so the completion handler is released
    /// without running and `finish` never comes. Suspension does this on
    /// purpose, and the record outlives it because the tab keeps its id — so
    /// a reservation this old is treated as lost rather than believed
    /// forever. See `CAPTURE_TIMEOUT`.
    #[test]
    fn a_reservation_nothing_ever_finished_expires() {
        let gate = CaptureGate::default();
        assert!(gate.try_begin("1"));

        gate.tabs.lock().get_mut("1").unwrap().started_at =
            Instant::now() - CAPTURE_TIMEOUT + Duration::from_millis(50);
        assert!(!gate.try_begin("1"), "a live capture was cut short");

        gate.tabs.lock().get_mut("1").unwrap().started_at =
            Instant::now() - CAPTURE_TIMEOUT - Duration::from_millis(1);
        assert!(
            gate.try_begin("1"),
            "the tab was left unable to capture for the rest of the session"
        );
    }

    #[test]
    fn forgetting_a_closed_tab_drops_its_record() {
        let gate = CaptureGate::default();
        gate.try_begin("1");
        gate.forget("1");
        assert!(
            gate.tabs.lock().is_empty(),
            "closed tab left a record behind"
        );
        assert!(gate.try_begin("1"));
    }

    #[test]
    fn finishing_an_unknown_tab_is_a_no_op() {
        let gate = CaptureGate::default();
        gate.finish("never-seen");
        gate.forget("never-seen");
    }
}
