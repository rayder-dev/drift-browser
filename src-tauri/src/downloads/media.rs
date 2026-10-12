//! Streams a tab's page has loaded, noticed as they go by.
//!
//! A video player never starts a "download": the page's script asks for a
//! playlist, a manifest or a media file, and WebView2 reports the response like
//! any other. `adblock::webview_filter`'s response handler passes each one
//! here; what looks like media is kept per tab, with the request headers the
//! browser actually sent, so a later download can ask for it the same way
//! (same `Referer`, same `Origin`, the frame's own address and not the tab's).
//!
//! Only the list is kept: nothing is fetched at sniffing time.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use parking_lot::Mutex;
use serde::Serialize;

/// Most candidates kept for one tab; the oldest go first.
const MAX_PER_TAB: usize = 40;
/// A media response smaller than this is a segment, a preview or an ad
/// bumper, not the thing somebody wants to keep.
const MIN_DIRECT_BYTES: i64 = 256 * 1024;

#[derive(Clone, Copy, Serialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum MediaKind {
    /// A media file that plays as it is (`.mp4`, `.webm`, `.mp3`).
    Direct,
    /// An HLS playlist.
    Hls,
    /// A DASH manifest.
    Dash,
}

#[derive(Clone, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MediaCandidate {
    pub id: String,
    pub url: String,
    pub kind: MediaKind,
    pub content_type: String,
    pub size: Option<i64>,
    /// The `Referer` the browser sent for this request, when it sent one.
    pub referer: Option<String>,
    /// The `Origin` it sent, when it sent one.
    pub origin: Option<String>,
    /// The address of the tab's page when this was seen.
    pub page_url: String,
    pub detected_at: i64,
}

/// What the response handler read off one response and its request.
pub struct Observed<'a> {
    pub url: &'a str,
    pub status: u16,
    pub content_type: &'a str,
    /// `Content-Length`, or the total out of `Content-Range` on a 206.
    pub size: Option<i64>,
    pub referer: Option<String>,
    pub origin: Option<String>,
    pub page_url: &'a str,
}

/// Extensions whose responses are pieces of a stream, never the stream.
const SEGMENT_EXTENSIONS: &[&str] = &[
    "ts", "m4s", "m4f", "cmfv", "cmfa", "cmft", "aac", "vtt", "webvtt", "srt", "fmp4", "key",
];
const MEDIA_EXTENSIONS: &[&str] = &[
    "mp4", "m4v", "webm", "mkv", "mov", "flv", "avi", "wmv", "mpg", "mpeg", "3gp", "mp3", "m4a", "ogg",
    "oga", "ogv", "opus", "wav", "flac",
];

/// Whether a response is a stream worth offering, and which kind.
pub fn classify(url: &str, status: u16, content_type: &str, size: Option<i64>) -> Option<MediaKind> {
    if status != 200 && status != 206 {
        return None;
    }
    let parsed = tauri::Url::parse(url).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    let path = parsed.path().to_ascii_lowercase();
    let ct = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();

    if ct.contains("mpegurl") || path.ends_with(".m3u8") {
        return Some(MediaKind::Hls);
    }
    if ct == "application/dash+xml" || path.ends_with(".mpd") {
        return Some(MediaKind::Dash);
    }

    let ext = path.rsplit_once('.').map(|(_, e)| e).unwrap_or("");
    if SEGMENT_EXTENSIONS.contains(&ext) || ct == "video/mp2t" || ct == "video/iso.segment" {
        return None;
    }
    // YouTube-style chunked playback: every request is a byte range of one
    // stream, under an address that changes each time. The page-level fallback
    // (yt-dlp) is the way to such a video, not a list of two hundred chunks.
    if path.ends_with("/videoplayback")
        || parsed.query_pairs().any(|(k, _)| k == "range" || k == "bytestart")
    {
        return None;
    }

    let media_type = ct.starts_with("video/") || ct.starts_with("audio/") || ct == "application/ogg";
    let octet = ct.is_empty() || ct == "application/octet-stream" || ct == "binary/octet-stream";
    if !(media_type || (octet && MEDIA_EXTENSIONS.contains(&ext))) {
        return None;
    }
    match size {
        Some(n) if n < MIN_DIRECT_BYTES => None,
        // No size to judge by: a video is plausible, a bare audio response
        // (a notification sound, a ping) is not.
        None if ct.starts_with("audio/") => None,
        _ => Some(MediaKind::Direct),
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// The same stream under a different token: scheme, host and path alone name
/// it, and the newest query string is the one that still works.
fn identity(url: &str) -> String {
    match tauri::Url::parse(url) {
        Ok(u) => format!("{}://{}{}", u.scheme(), u.host_str().unwrap_or(""), u.path()),
        Err(_) => url.to_string(),
    }
}

#[derive(Default)]
pub struct MediaSniffer {
    tabs: Mutex<HashMap<String, Vec<MediaCandidate>>>,
    next_id: AtomicU64,
}

impl MediaSniffer {
    /// Notes a response. Returns the candidate when it is *new* to the tab —
    /// the caller announces only those; a refreshed token is not news.
    pub fn observe(&self, tab_id: &str, seen: Observed<'_>) -> Option<MediaCandidate> {
        let kind = classify(seen.url, seen.status, seen.content_type, seen.size)?;
        let key = identity(seen.url);
        let mut tabs = self.tabs.lock();
        let list = tabs.entry(tab_id.to_string()).or_default();

        if let Some(existing) = list.iter_mut().find(|c| c.kind == kind && identity(&c.url) == key) {
            existing.url = seen.url.to_string();
            if seen.referer.is_some() {
                existing.referer = seen.referer;
            }
            if seen.origin.is_some() {
                existing.origin = seen.origin;
            }
            if existing.size.is_none() {
                existing.size = seen.size;
            }
            return None;
        }

        let candidate = MediaCandidate {
            id: (self.next_id.fetch_add(1, Ordering::Relaxed) + 1).to_string(),
            url: seen.url.to_string(),
            kind,
            content_type: seen.content_type.to_string(),
            size: seen.size,
            referer: seen.referer,
            origin: seen.origin,
            page_url: seen.page_url.to_string(),
            detected_at: now_ms(),
        };
        list.push(candidate.clone());
        if list.len() > MAX_PER_TAB {
            list.remove(0);
        }
        Some(candidate)
    }

    pub fn list(&self, tab_id: &str) -> Vec<MediaCandidate> {
        self.tabs.lock().get(tab_id).cloned().unwrap_or_default()
    }

    pub fn count(&self, tab_id: &str) -> usize {
        self.tabs.lock().get(tab_id).map_or(0, Vec::len)
    }

    pub fn get(&self, tab_id: &str, id: &str) -> Option<MediaCandidate> {
        self.tabs
            .lock()
            .get(tab_id)?
            .iter()
            .find(|c| c.id == id)
            .cloned()
    }

    /// Forgets a tab's list — a new page was opened in it, or it was closed.
    /// True when there was something to forget.
    pub fn clear(&self, tab_id: &str) -> bool {
        self.tabs
            .lock()
            .remove(tab_id)
            .is_some_and(|list| !list.is_empty())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MB: i64 = 1024 * 1024;

    #[test]
    fn playlists_and_manifests_are_found_by_type_or_by_name() {
        assert_eq!(
            classify("https://c.test/a/master.m3u8?t=1", 200, "application/vnd.apple.mpegurl", None),
            Some(MediaKind::Hls)
        );
        // Servers that answer a playlist as text/plain.
        assert_eq!(classify("https://c.test/a.m3u8", 200, "text/plain", None), Some(MediaKind::Hls));
        assert_eq!(
            classify("https://c.test/m.mpd", 200, "application/dash+xml", None),
            Some(MediaKind::Dash)
        );
    }

    #[test]
    fn stream_pieces_are_not_candidates() {
        assert_eq!(classify("https://c.test/seg-1.ts", 200, "video/mp2t", Some(2 * MB)), None);
        assert_eq!(classify("https://c.test/init.m4s", 200, "video/mp4", Some(2 * MB)), None);
        assert_eq!(classify("https://c.test/audio.aac", 200, "audio/aac", Some(2 * MB)), None);
        assert_eq!(
            classify("https://r1.googlevideo.com/videoplayback?id=1", 200, "video/mp4", Some(2 * MB)),
            None
        );
        assert_eq!(classify("https://c.test/v.mp4?range=0-999", 206, "video/mp4", Some(2 * MB)), None);
    }

    #[test]
    fn small_responses_and_failures_are_ignored() {
        assert_eq!(classify("https://c.test/ad.mp4", 200, "video/mp4", Some(50_000)), None);
        assert_eq!(classify("https://c.test/v.mp4", 404, "video/mp4", Some(9 * MB)), None);
        assert_eq!(classify("https://c.test/ping.mp3", 200, "audio/mpeg", None), None);
        assert_eq!(classify("blob:https://c.test/uuid", 200, "video/mp4", Some(9 * MB)), None);
    }

    #[test]
    fn real_files_are_found_by_type_or_by_extension() {
        assert_eq!(classify("https://c.test/v.mp4", 200, "video/mp4", Some(9 * MB)), Some(MediaKind::Direct));
        assert_eq!(classify("https://c.test/stream", 200, "video/webm", None), Some(MediaKind::Direct));
        assert_eq!(
            classify("https://c.test/dl/clip.mkv", 200, "application/octet-stream", Some(40 * MB)),
            Some(MediaKind::Direct)
        );
        assert_eq!(classify("https://c.test/app.bin", 200, "application/octet-stream", Some(40 * MB)), None);
        assert_eq!(classify("https://c.test/song.mp3", 206, "audio/mpeg", Some(5 * MB)), Some(MediaKind::Direct));
    }

    fn seen<'a>(url: &'a str, referer: Option<&str>) -> Observed<'a> {
        Observed {
            url,
            status: 200,
            content_type: "video/mp4",
            size: Some(9 * MB),
            referer: referer.map(str::to_string),
            origin: None,
            page_url: "https://site.test/watch",
        }
    }

    #[test]
    fn a_refreshed_token_updates_the_candidate_instead_of_adding_one() {
        let sniffer = MediaSniffer::default();
        let first = sniffer.observe("t1", seen("https://c.test/v.mp4?token=a", None));
        assert!(first.is_some());
        let again = sniffer.observe("t1", seen("https://c.test/v.mp4?token=b", Some("https://site.test/")));
        assert!(again.is_none(), "a re-request is not news");

        let list = sniffer.list("t1");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].url, "https://c.test/v.mp4?token=b");
        assert_eq!(list[0].referer.as_deref(), Some("https://site.test/"));
    }

    #[test]
    fn tabs_are_separate_and_clear_forgets_one() {
        let sniffer = MediaSniffer::default();
        sniffer.observe("t1", seen("https://c.test/a.mp4", None));
        sniffer.observe("t2", seen("https://c.test/b.mp4", None));
        assert_eq!(sniffer.count("t1"), 1);
        assert!(sniffer.clear("t1"));
        assert!(!sniffer.clear("t1"));
        assert_eq!(sniffer.count("t1"), 0);
        assert_eq!(sniffer.count("t2"), 1);
    }

    #[test]
    fn the_list_is_capped_and_lookup_by_id_works() {
        let sniffer = MediaSniffer::default();
        let mut last = None;
        for n in 0..(MAX_PER_TAB + 5) {
            last = sniffer.observe("t", seen(&format!("https://c.test/v{n}.mp4"), None));
        }
        assert_eq!(sniffer.count("t"), MAX_PER_TAB);
        let last = last.unwrap();
        assert_eq!(sniffer.get("t", &last.id).unwrap().url, last.url);
        assert!(sniffer.get("t", "missing").is_none());
    }
}
