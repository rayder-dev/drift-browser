//! How long this browser's own request filter costs a page load.
//!
//! Every subresource a page fetches goes through `webview_filter`'s
//! `WebResourceRequested` handler, and WebView2 dispatches that event to the
//! app's UI thread and waits for it to return before the request proceeds.
//! So the filter's cost is not amortised or parallel: it is added to the page
//! load once per request, in series, behind whatever else that thread is
//! doing.
//!
//! That makes "the browser is slow" answerable rather than arguable. A page
//! that takes eight seconds while the filter accounts for forty milliseconds
//! of it is a network problem and no amount of tuning here will touch it; the
//! same page with three seconds inside the filter is this code's fault. Both
//! look identical from the outside, which is why this counts.
//!
//! Deliberately two numbers and not a profiler: request count and total time
//! inside the handler, per navigation, logged when the page finishes. The
//! overhead is one `Instant::now()` pair and two atomic adds per request.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use parking_lot::Mutex;

/// Per-tab counters, reset when a navigation starts.
#[derive(Default)]
pub struct FilterTiming {
    requests: AtomicU64,
    blocked: AtomicU64,
    micros: AtomicU64,
    /// The page's own top-level request: its URL while it is in flight, and
    /// how long it took once the response came back.
    ///
    /// This is the number that separates the two ways a page is slow. If the
    /// document alone took eighteen of twenty seconds, nothing was wrong
    /// except the wait for the server's first byte — a network, a DNS, or a
    /// connection being sat on. If the document arrived in 200ms and the page
    /// still took twenty seconds, the time went into what the page then went
    /// on to fetch, which is a different problem with different answers.
    document: Mutex<Option<(String, Instant)>>,
    document_millis: AtomicU64,
}

impl FilterTiming {
    /// Records one pass through the request handler.
    pub fn record(&self, elapsed_micros: u64, blocked: bool) {
        self.requests.fetch_add(1, Ordering::Relaxed);
        self.micros.fetch_add(elapsed_micros, Ordering::Relaxed);
        if blocked {
            self.blocked.fetch_add(1, Ordering::Relaxed);
        }
    }

    /// Notes that this URL is the navigation's own document request.
    pub fn document_started(&self, url: &str) {
        *self.document.lock() = Some((url.to_string(), Instant::now()));
    }

    /// Records a response, keeping only the one for the document request.
    ///
    /// Takes the URL by reference and compares before allocating: this runs
    /// for every response the page receives, and all but one of them are not
    /// the document.
    pub fn response_received(&self, url: &str) {
        let mut document = self.document.lock();
        let Some((document_url, started)) = document.as_ref() else {
            return;
        };
        if document_url != url {
            return;
        }
        self.document_millis
            .store(started.elapsed().as_millis() as u64, Ordering::Relaxed);
        *document = None;
    }

    /// Reads and clears — a navigation's figures belong to that navigation.
    pub fn take(&self) -> (u64, u64, u64, u64) {
        *self.document.lock() = None;
        (
            self.requests.swap(0, Ordering::Relaxed),
            self.blocked.swap(0, Ordering::Relaxed),
            self.micros.swap(0, Ordering::Relaxed),
            self.document_millis.swap(0, Ordering::Relaxed),
        )
    }
}

/// Everything the timing log needs, keyed by tab id.
///
/// A `Mutex<HashMap>` rather than per-tab state threaded through the webview
/// setup: the request handler and the page-load handler are separate closures
/// built at different points, and this is the one thing they both need to see.
/// Contended only by the tabs of one window, and held for a hash lookup.
#[derive(Default)]
pub struct NavigationTimings {
    started: Mutex<HashMap<String, Instant>>,
    filters: Mutex<HashMap<String, std::sync::Arc<FilterTiming>>>,
}

impl NavigationTimings {
    /// The counters for one tab, created on first use.
    pub fn filter(&self, tab_id: &str) -> std::sync::Arc<FilterTiming> {
        self.filters
            .lock()
            .entry(tab_id.to_string())
            .or_default()
            .clone()
    }

    /// Marks the start of a navigation, discarding any figures left from a
    /// previous one that never finished (a navigation cancelled by another).
    pub fn start(&self, tab_id: &str) {
        self.started
            .lock()
            .insert(tab_id.to_string(), Instant::now());
        self.filter(tab_id).take();
    }

    /// Logs what the finished navigation cost, if its start was seen.
    ///
    /// Silent for a navigation with no recorded start — a document restored
    /// from the back/forward cache, or one that began before this tab's
    /// handlers were installed — rather than reporting a duration measured
    /// from nothing.
    pub fn finish(&self, tab_id: &str, url: &str) {
        let Some(started) = self.started.lock().remove(tab_id) else {
            return;
        };
        let total_ms = started.elapsed().as_millis();
        let (requests, blocked, micros, document_ms) = self.filter(tab_id).take();
        let filter_ms = micros as f64 / 1000.0;
        let document = if document_ms > 0 {
            format!("{document_ms}ms")
        } else {
            "–".to_string()
        };
        let shown: String = url.chars().take(100).collect();
        log::info!(
            "tab {tab_id}: loaded in {total_ms}ms – main document {document} – {requests} \
             requests through the filter ({blocked} blocked) costing {filter_ms:.0}ms of it \
             – {shown}"
        );
    }

    pub fn forget(&self, tab_id: &str) {
        self.started.lock().remove(tab_id);
        self.filters.lock().remove(tab_id);
    }
}
