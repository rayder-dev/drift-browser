//! On-demand full-viewport screenshot capture for the screenshot tool (see
//! `commands::screenshot` and `src/screenshot/ScreenshotEditor.tsx`).
//!
//! Shares its actual capture mechanism with `thumbnails/mod.rs` (WebView2's
//! `CapturePreview`, resolved off the tab's own webview the same way
//! `commands::tabs::capture_tab_thumbnail` does) but differs in two ways: PNG
//! instead of JPEG (a screenshot should be lossless; a hover-preview
//! thumbnail doesn't need to be), and no `CaptureGate` throttling — this is a
//! single explicit user action, not a background poll competing with three
//! other trigger sites.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use webview2_com::CapturePreviewCompletedHandler;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
};
use windows::Win32::Foundation::HGLOBAL;
use windows::Win32::System::Com::StructuredStorage::CreateStreamOnHGlobal;

use crate::state::tab_state::tab_webview_label;
use crate::thumbnails::read_stream_bytes;

/// Captures tab `id`'s current viewport and hands the result (a
/// `data:image/png;base64,...` URL, or an error) to `deliver`. Asynchronous
/// for the same reason `memory::sample`/`thumbnails::capture_and_emit` are:
/// `CapturePreview` is a completion-handler API, and pumping a nested
/// message loop to await it from the main thread deadlocks the app.
pub fn capture(
    app: &AppHandle,
    id: &str,
    deliver: impl FnOnce(Result<String, String>) + Send + 'static,
) {
    let Some(webview) = app.get_webview(&tab_webview_label(id)) else {
        deliver(Err(format!("no webview for tab \"{id}\"")));
        return;
    };

    let mut deliver = Some(deliver);
    let _ = webview.with_webview(move |platform_webview| {
        let Some(deliver) = deliver.take() else {
            return;
        };
        let webview2 = match unsafe { platform_webview.controller().CoreWebView2() } {
            Ok(w) => w,
            Err(e) => {
                deliver(Err(e.to_string()));
                return;
            }
        };
        capture_from_webview2(&webview2, deliver);
    });
}

fn capture_from_webview2(
    webview2: &ICoreWebView2,
    deliver: impl FnOnce(Result<String, String>) + Send + 'static,
) {
    let Ok(stream) = (unsafe { CreateStreamOnHGlobal(HGLOBAL::default(), true) }) else {
        deliver(Err("could not allocate a capture stream".to_string()));
        return;
    };
    let stream_for_capture = stream.clone();

    let mut deliver = Some(deliver);
    let handler = CapturePreviewCompletedHandler::create(Box::new(move |hresult| {
        let Some(deliver) = deliver.take() else {
            return Ok(());
        };
        if let Err(e) = hresult {
            deliver(Err(e.to_string()));
            return Ok(());
        }
        match read_stream_bytes(&stream) {
            Some(bytes) => {
                use base64::engine::general_purpose::STANDARD;
                use base64::Engine;
                deliver(Ok(format!(
                    "data:image/png;base64,{}",
                    STANDARD.encode(bytes)
                )));
            }
            None => deliver(Err("capture produced no data".to_string())),
        }
        Ok(())
    }));

    if let Err(e) = unsafe {
        webview2.CapturePreview(
            COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
            &stream_for_capture,
            &handler,
        )
    } {
        log::debug!("CapturePreview failed to start for screenshot: {e}");
    }
}

/// One viewport-sized tile of a full-page capture, positioned at `y` (CSS
/// pixels, the scroll offset it was captured at) — stitched into one image
/// on the frontend via `<canvas>` (see `src/lib/screenshotStitch.ts`).
/// Stitching happens there rather than in Rust so this doesn't need an
/// image-decoding crate: `capture` already hands back a ready-to-use PNG
/// data URL per tile, and `drawImage` onto an offscreen canvas is exactly
/// what compositing them is for.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureTile {
    pub data_url: String,
    pub y: f64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FullPageCapture {
    pub tiles: Vec<CaptureTile>,
    pub page_width: f64,
    pub page_height: f64,
    pub viewport_height: f64,
    pub device_pixel_ratio: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageMetrics {
    scroll_width: f64,
    scroll_height: f64,
    inner_height: f64,
    device_pixel_ratio: f64,
    scroll_y: f64,
}

/// Hides every `position: fixed`/`position: sticky` element (headers, cookie
/// banners, "back to top" buttons) for the duration of a full-page capture —
/// left alone, one would be captured fresh in *every* tile and duplicate
/// down the stitched image once per scroll step instead of appearing once.
/// `visibility: hidden` (not `display: none`) so layout doesn't reflow and
/// shift where everything else sits mid-capture. Computed via
/// `getComputedStyle` rather than a CSS selector because CSS has no way to
/// select "elements whose *computed* position is fixed" — only elements
/// with `position: fixed` literally in their own inline style or a
/// specific stylesheet rule, which misses the common case of a class-based
/// sticky header.
const HIDE_FIXED_SCRIPT: &str = r#"(function(){
  if (window.__driftFullPageHidden) return;
  var hidden = [];
  var all = document.querySelectorAll('*');
  for (var i = 0; i < all.length; i++) {
    var el = all[i];
    var cs = getComputedStyle(el);
    if (cs.position === 'fixed' || cs.position === 'sticky') {
      hidden.push([el, el.style.visibility]);
      el.style.visibility = 'hidden';
    }
  }
  window.__driftFullPageHidden = hidden;
})();"#;

const RESTORE_FIXED_SCRIPT: &str = r#"(function(){
  var hidden = window.__driftFullPageHidden;
  if (!hidden) return;
  hidden.forEach(function (pair) { pair[0].style.visibility = pair[1]; });
  window.__driftFullPageHidden = null;
})();"#;

const METRICS_SCRIPT: &str = "(function(){return {scrollWidth:document.documentElement.scrollWidth,scrollHeight:document.documentElement.scrollHeight,innerHeight:window.innerHeight,devicePixelRatio:window.devicePixelRatio||1,scrollY:window.scrollY};})()";

/// Upper bound on how many viewport tiles one full-page capture can take —
/// a page with runaway/infinite-scroll content (a social feed, say) would
/// otherwise turn "screenshot this page" into an unbounded capture loop
/// instead of a single explicit, finite user action.
const MAX_TILES: usize = 40;
/// Settle time after each scroll before capturing — lets layout finish and
/// gives lazy-loaded images in the newly visible area a chance to start
/// rendering. Best-effort: a page that lazy-loads slower than this may still
/// show a placeholder in that tile, the same limitation any scroll-and-
/// stitch screenshot tool has without stalling indefinitely on a page that
/// never finishes loading more content.
const SCROLL_SETTLE: std::time::Duration = std::time::Duration::from_millis(180);

/// Evaluates `script` and deserializes its JSON-serialized result —
/// `Webview::eval_with_callback` already hands the result back JSON-encoded
/// (see `adblock::webview_filter`'s skip-button poller for the same
/// pattern), so this only adds the oneshot plumbing to `.await` it and the
/// actual `serde_json` decode.
async fn eval_json<T: serde::de::DeserializeOwned>(
    webview: &tauri::Webview,
    script: &str,
) -> Result<T, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let tx = std::sync::Arc::new(parking_lot::Mutex::new(Some(tx)));
    webview
        .eval_with_callback(script, move |result: String| {
            if let Some(tx) = tx.lock().take() {
                let _ = tx.send(result);
            }
        })
        .map_err(|e| e.to_string())?;
    let raw = rx
        .await
        .map_err(|_| "eval callback was dropped".to_string())?;
    serde_json::from_str(&raw).map_err(|e| e.to_string())
}

/// `capture` above wrapped in the same `run_on_main_thread` + oneshot
/// dance `commands::screenshot::capture_screenshot` uses — `CapturePreview`
/// is a raw COM call and must run on the main/STA thread, unlike
/// `eval_with_callback`, which `capture_full_page`'s loop also needs and
/// which Tauri lets be called from any thread. Factored out so the loop can
/// await one tile capture per iteration without duplicating that dance.
async fn capture_tile(app: &AppHandle, id: &str) -> Result<String, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let app_for_capture = app.clone();
    let id = id.to_string();
    app.run_on_main_thread(move || {
        capture(&app_for_capture, &id, move |result| {
            let _ = tx.send(result);
        });
    })
    .map_err(|e| e.to_string())?;
    rx.await
        .map_err(|_| "tile capture was dropped".to_string())?
}

/// Captures tab `id`'s entire scrollable page as a series of viewport-sized
/// tiles, scrolling between each — see `CaptureTile`'s doc comment for why
/// stitching them into one image happens on the frontend instead of here.
/// Restores the page's original scroll position and un-hides fixed/sticky
/// elements before returning, success or failure, so a screenshot never
/// leaves the page visibly different from how the user found it.
pub async fn capture_full_page(app: &AppHandle, id: &str) -> Result<FullPageCapture, String> {
    let Some(webview) = app.get_webview(&tab_webview_label(id)) else {
        return Err(format!("no webview for tab \"{id}\""));
    };

    let metrics: PageMetrics = eval_json(&webview, METRICS_SCRIPT).await?;
    let _ = webview.eval(HIDE_FIXED_SCRIPT);

    let result = capture_tiles(app, id, &webview, &metrics).await;

    let _ = webview.eval(RESTORE_FIXED_SCRIPT);
    let _ = webview.eval(format!("window.scrollTo(0,{})", metrics.scroll_y));

    result
}

async fn capture_tiles(
    app: &AppHandle,
    id: &str,
    webview: &tauri::Webview,
    metrics: &PageMetrics,
) -> Result<FullPageCapture, String> {
    let viewport_height = metrics.inner_height.max(1.0);
    let page_height = metrics.scroll_height.max(viewport_height);
    let max_scroll_y = (page_height - viewport_height).max(0.0);

    let mut tiles = Vec::new();
    let mut y = 0.0f64;
    loop {
        let target_y = y.min(max_scroll_y);
        let _ = webview.eval(format!("window.scrollTo(0,{target_y})"));
        tokio::time::sleep(SCROLL_SETTLE).await;

        let data_url = capture_tile(app, id).await?;
        tiles.push(CaptureTile {
            data_url,
            y: target_y,
        });

        if target_y >= max_scroll_y - 0.5 || tiles.len() >= MAX_TILES {
            break;
        }
        y = target_y + viewport_height;
    }

    Ok(FullPageCapture {
        tiles,
        page_width: metrics.scroll_width,
        page_height,
        viewport_height,
        device_pixel_ratio: metrics.device_pixel_ratio,
    })
}
