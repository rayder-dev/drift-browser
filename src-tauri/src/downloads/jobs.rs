//! Downloads that are not one plain request.
//!
//! A video on a page is rarely a file. It is a playlist of hundreds of
//! segments, a manifest naming separate picture and sound, an address that
//! only works from inside the page, or a player so tangled that a dedicated
//! tool is the only way to its stream. This module is the ladder of methods
//! tried for those, cheapest first, each one only when the one before it could
//! not:
//!
//! | stream | methods, in order |
//! |---|---|
//! | HLS (`.m3u8`) | ffmpeg → this module's own segment downloader (AES-128) → yt-dlp on the page |
//! | DASH (`.mpd`) | ffmpeg → yt-dlp on the page |
//! | a page | yt-dlp |
//! | a plain file that refused `reqwest` | the tab's own network stack (CDP), see `fetch_via_page` |
//!
//! Three rules hold across all of them:
//!
//! * A stream protected by a DRM system is refused before anything is fetched
//!   (`manifest::hls_protection`, `manifest::mpd_protection`). No method here
//!   works around protection, and none is attempted by the tools either.
//! * The page's cookies go only to the host they were read for (`Headers`), so
//!   a manifest that names a third party's server cannot collect them.
//! * Everything handed to ffmpeg is `http`/`https` and its protocol whitelist
//!   excludes `file:`, so a playlist cannot make it read the disk.

use std::collections::{HashMap, VecDeque};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Url};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use super::failure::{is_html_masquerading, Failure};
use super::manager::{part_path, unique_download_path, DownloadManager};
use super::manifest::{self, Playlist, Protection};
use super::media::{MediaCandidate, MediaKind, MediaSniffer};
use super::storage::{DownloadSource, DownloadState, DownloadsState};
use super::tools::{self, Tool};

const PROGRESS_INTERVAL: Duration = Duration::from_millis(200);
/// Playlists and manifests are text of a few kilobytes; one bigger than this
/// is not one.
const MAX_MANIFEST_BYTES: usize = 8 * 1024 * 1024;
const SEGMENT_CONCURRENCY: usize = 6;
const SEGMENT_ATTEMPTS: u32 = 3;

// ---------------------------------------------------------------------------
// Request headers
// ---------------------------------------------------------------------------

/// The headers a stream is asked for with: what the page's own player sent.
#[derive(Clone, Debug, Default)]
pub struct Headers {
    pub referer: Option<String>,
    pub origin: Option<String>,
    cookie: String,
    cookie_host: Option<String>,
}

fn host_of(url: &str) -> Option<String> {
    Url::parse(url).ok()?.host_str().map(|h| h.to_ascii_lowercase())
}

/// Whether `host` is the cookie's own host or below it.
fn in_cookie_scope(host: &str, cookie_host: &str) -> bool {
    host == cookie_host || host.ends_with(&format!(".{cookie_host}"))
}

/// A header value with anything that could end the line removed.
fn one_line(value: &str) -> String {
    value.chars().filter(|c| !c.is_control()).collect()
}

impl Headers {
    /// `cookie` is what the tab would send to `cookie_url`.
    pub fn new(referer: Option<String>, origin: Option<String>, cookie: String, cookie_url: &str) -> Self {
        Self {
            referer,
            origin,
            cookie_host: if cookie.is_empty() { None } else { host_of(cookie_url) },
            cookie,
        }
    }

    fn cookie_for(&self, url: &str) -> Option<&str> {
        let scope = self.cookie_host.as_deref()?;
        let host = host_of(url)?;
        (!self.cookie.is_empty() && in_cookie_scope(&host, scope)).then_some(self.cookie.as_str())
    }

    fn apply(&self, request: reqwest::RequestBuilder, url: &str) -> reqwest::RequestBuilder {
        let mut request = request;
        if let Some(referer) = &self.referer {
            request = request.header(reqwest::header::REFERER, one_line(referer));
        }
        if let Some(origin) = &self.origin {
            request = request.header(reqwest::header::ORIGIN, one_line(origin));
        }
        if let Some(cookie) = self.cookie_for(url) {
            request = request.header(reqwest::header::COOKIE, one_line(cookie));
        }
        request
    }

    /// The `-headers` block for ffmpeg. ffmpeg sends it on every request it
    /// makes for the input — segments on other hosts included — so the cookie
    /// goes in only when *every* address it will be sent to is in scope.
    pub fn ffmpeg_block(&self, urls: &[&str]) -> String {
        let mut block = String::new();
        if let Some(referer) = &self.referer {
            block.push_str(&format!("Referer: {}\r\n", one_line(referer)));
        }
        if let Some(origin) = &self.origin {
            block.push_str(&format!("Origin: {}\r\n", one_line(origin)));
        }
        if !urls.is_empty() && urls.iter().all(|u| self.cookie_for(u).is_some()) {
            block.push_str(&format!("Cookie: {}\r\n", one_line(&self.cookie)));
        }
        block
    }
}

// ---------------------------------------------------------------------------
// Job description
// ---------------------------------------------------------------------------

/// Everything a media job needs to run, and to be run again.
#[derive(Clone, Debug)]
pub struct JobRequest {
    pub id: String,
    pub source: DownloadSource,
    /// The stream (HLS/DASH) or, for `Page`, the page.
    pub url: String,
    pub page_url: Option<String>,
    pub headers: Headers,
    /// What the *page* would send, for yt-dlp's cookie file.
    pub page_cookie: String,
    pub variant_url: Option<String>,
    /// Where the finished file goes. Its `.part` is already claimed.
    pub dest: PathBuf,
}

struct Done {
    part: PathBuf,
    dest: PathBuf,
    bytes: i64,
    /// A folder to remove once the file has been moved out of it.
    cleanup: Option<PathBuf>,
}

fn changed(app: &AppHandle) {
    let _ = app.emit("downloads-changed", ());
}

fn note(app: &AppHandle, id: &str, note: Option<&str>) {
    app.state::<DownloadsState>().set_note(id, note);
    changed(app);
}

/// Throttled progress, in the same event the plain transfer sends.
struct Progress {
    app: AppHandle,
    id: String,
    last: Instant,
}

impl Progress {
    fn new(app: &AppHandle, id: &str) -> Self {
        Self {
            app: app.clone(),
            id: id.to_string(),
            last: Instant::now() - PROGRESS_INTERVAL,
        }
    }

    fn report(&mut self, received: i64, total: Option<i64>, force: bool) {
        if !force && self.last.elapsed() < PROGRESS_INTERVAL {
            return;
        }
        self.last = Instant::now();
        self.app.state::<DownloadsState>().update_progress(&self.id, received, total);
        let _ = self.app.emit(
            "download-progress",
            serde_json::json!({ "id": &self.id, "receivedBytes": received, "totalBytes": total }),
        );
    }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/// Runs a media job to the end and records how it ended.
pub async fn run(app: AppHandle, client: reqwest::Client, req: JobRequest) {
    let downloads = app.state::<DownloadsState>();
    downloads.set_failure(&req.id, None, None);

    let result = match req.source {
        DownloadSource::Hls => run_hls(&app, &client, &req).await,
        DownloadSource::Dash => run_dash(&app, &client, &req).await,
        DownloadSource::Page => run_page(&app, &req).await,
        DownloadSource::Direct => Err(Failure::no_stream("not a media job")),
    };
    downloads.set_note(&req.id, None);

    match result {
        Ok(done) => {
            super::manager::finalize(&app, &req.id, &done.part, &done.dest, done.bytes, &req.url).await;
            if let Some(dir) = done.cleanup {
                let _ = std::fs::remove_dir_all(dir);
            }
        }
        Err(failure) => {
            log::info!("media job {} failed: {} ({:?})", req.id, failure.code, failure.detail);
            downloads.set_failure(&req.id, Some(failure.code), failure.detail);
            downloads.set_state(&req.id, DownloadState::Failed);
            changed(&app);
        }
    }
}

fn protection_failure(protection: Protection, scheme: &str) -> Failure {
    match protection {
        Protection::Drm(system) => Failure::drm(&system),
        Protection::SampleAes => Failure::unsupported(&format!("{scheme}: SAMPLE-AES encryption")),
    }
}

/// Of the reasons the methods failed, the one worth showing: a refusal by the
/// server says more than "the tool gave up", and the first refusal came from
/// the stream itself.
fn most_informative(first: Option<Failure>, last: Failure) -> Failure {
    match first {
        Some(first) if first.another_method_may_work() && !first.code.starts_with("tool_") => first,
        _ => last,
    }
}

// ---------------------------------------------------------------------------
// Fetching text
// ---------------------------------------------------------------------------

/// A transport error as a `Failure`. reqwest's own text carries the address,
/// query string and all — in the kind of link that fails here, a token — and a
/// failure is shown on the downloads page and stored in `downloads.json`.
fn net_error(error: reqwest::Error) -> Failure {
    Failure::network(&error.without_url().to_string())
}

async fn get_text(client: &reqwest::Client, headers: &Headers, url: &str) -> Result<String, Failure> {
    let response = headers
        .apply(client.get(url), url)
        .send()
        .await
        .map_err(net_error)?;
    let status = response.status();
    if !status.is_success() {
        return Err(Failure::http(status.as_u16(), status.canonical_reason().unwrap_or("")));
    }
    let bytes = response.bytes().await.map_err(net_error)?;
    if bytes.len() > MAX_MANIFEST_BYTES {
        return Err(Failure::no_stream("the playlist is too large to be one"));
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn require_http(url: &str) -> Result<(), Failure> {
    match Url::parse(url) {
        Ok(u) if matches!(u.scheme(), "http" | "https") => Ok(()),
        _ => Err(Failure::no_stream("only http and https streams are downloaded")),
    }
}

// ---------------------------------------------------------------------------
// HLS
// ---------------------------------------------------------------------------

struct HlsPlan {
    /// The playlist that lists the segments (a variant, or the stream itself).
    video_url: String,
    audio_url: Option<String>,
    /// That playlist's text, when it could be read.
    media_text: Option<String>,
}

async fn run_hls(app: &AppHandle, client: &reqwest::Client, req: &JobRequest) -> Result<Done, Failure> {
    require_http(&req.url)?;
    let mut refused: Option<Failure> = None;
    let mut plan: Option<HlsPlan> = None;

    match get_text(client, &req.headers, &req.url).await {
        Ok(text) => {
            if let Some(p) = manifest::hls_protection(&text) {
                return Err(protection_failure(p, "HLS"));
            }
            let base = Url::parse(&req.url).map_err(|e| Failure::no_stream(&e.to_string()))?;
            match manifest::parse_hls(&text, &base) {
                Ok(Playlist::Master { variants, renditions }) => {
                    let variant = manifest::pick_variant(&variants, req.variant_url.as_deref())
                        .ok_or_else(|| Failure::no_stream("the playlist lists no streams"))?;
                    let audio_url = manifest::audio_rendition(variant, &renditions).and_then(|r| r.uri.clone());
                    let media_text = match get_text(client, &req.headers, &variant.url).await {
                        Ok(text) => {
                            if let Some(p) = manifest::hls_protection(&text) {
                                return Err(protection_failure(p, "HLS"));
                            }
                            Some(text)
                        }
                        Err(f) => {
                            refused = Some(f);
                            None
                        }
                    };
                    plan = Some(HlsPlan { video_url: variant.url.clone(), audio_url, media_text });
                }
                Ok(Playlist::Media { .. }) => {
                    plan = Some(HlsPlan { video_url: req.url.clone(), audio_url: None, media_text: Some(text) });
                }
                Err(e) => refused = Some(Failure::no_stream(&e)),
            }
        }
        Err(f) => refused = Some(f),
    }

    // 1. ffmpeg, on the variant when one was chosen, else on the address given.
    let mut inputs = vec![plan.as_ref().map_or(req.url.clone(), |p| p.video_url.clone())];
    if let Some(audio) = plan.as_ref().and_then(|p| p.audio_url.clone()) {
        inputs.push(audio);
    }
    let mut last = match ffmpeg_tier(app, req, &inputs, true).await {
        Ok(done) => return Ok(done),
        Err(f) if f.is_final() => return Err(f),
        Err(f) => f,
    };

    // 2. This module's own downloader: one playlist, no separate sound.
    if let Some(plan) = plan.as_ref().filter(|p| p.audio_url.is_none()) {
        match native_hls_tier(app, client, req, plan).await {
            Ok(done) => return Ok(done),
            Err(f) if f.is_final() => return Err(f),
            Err(f) => {
                if last.code.starts_with("tool_") {
                    last = f;
                }
            }
        }
    }

    // 3. yt-dlp on the page the stream came from.
    if let Some(page) = &req.page_url {
        match ytdlp_tier(app, req, page).await {
            Ok(done) => return Ok(done),
            Err(f) if f.is_final() => return Err(f),
            Err(f) => last = f,
        }
    }
    Err(most_informative(refused, last))
}

async fn native_hls_tier(
    app: &AppHandle,
    client: &reqwest::Client,
    req: &JobRequest,
    plan: &HlsPlan,
) -> Result<Done, Failure> {
    let text = match &plan.media_text {
        Some(text) => text.clone(),
        None => get_text(client, &req.headers, &plan.video_url).await?,
    };
    let base = Url::parse(&plan.video_url).map_err(|e| Failure::no_stream(&e.to_string()))?;
    let Playlist::Media { segments, init, ended } =
        manifest::parse_hls(&text, &base).map_err(|e| Failure::no_stream(&e))?
    else {
        return Err(Failure::no_stream("the variant is itself a master playlist"));
    };
    if segments.is_empty() {
        return Err(Failure::no_stream("the playlist lists no segments"));
    }
    if !ended {
        return Err(Failure::unsupported("a live stream has no end to download"));
    }
    if segments
        .iter()
        .any(|s| s.key.as_ref().is_some_and(|k| k.method != "AES-128"))
    {
        return Err(Failure::unsupported("the segments use an encryption this browser does not undo"));
    }

    let wanted_ext = if init.is_some() { "mp4" } else { "ts" };
    let dest = retarget(app, &req.id, &req.dest, wanted_ext);
    let part = part_path(&dest);

    let mut file = tokio::fs::File::create(&part)
        .await
        .map_err(|e| Failure::disk(&e.to_string()))?;
    let mut written: i64 = 0;
    let mut progress = Progress::new(app, &req.id);

    if let Some(init) = &init {
        let bytes = fetch_bytes(client, &req.headers, &init.url, init.range).await?;
        file.write_all(&bytes).await.map_err(|e| Failure::disk(&e.to_string()))?;
        written += bytes.len() as i64;
    }

    use futures_util::StreamExt;
    let total_segments = segments.len();
    let keys: Arc<tokio::sync::Mutex<HashMap<String, [u8; 16]>>> = Arc::default();
    let fetches = futures_util::stream::iter(segments.into_iter().map(|segment| {
        let client = client.clone();
        let headers = req.headers.clone();
        let keys = keys.clone();
        async move { fetch_segment(&client, &headers, &keys, &segment).await }
    }))
    .buffered(SEGMENT_CONCURRENCY);
    futures_util::pin_mut!(fetches);

    let mut done_segments = 0usize;
    while let Some(piece) = fetches.next().await {
        let bytes = piece?;
        file.write_all(&bytes).await.map_err(|e| Failure::disk(&e.to_string()))?;
        written += bytes.len() as i64;
        done_segments += 1;
        // The size is not known up front; the share of segments done gives the
        // bar something honest to show.
        let estimate = written * total_segments as i64 / done_segments as i64;
        progress.report(written, Some(estimate), false);
    }
    file.flush().await.map_err(|e| Failure::disk(&e.to_string()))?;
    progress.report(written, Some(written), true);

    Ok(Done { part, dest, bytes: written, cleanup: None })
}

async fn fetch_bytes(
    client: &reqwest::Client,
    headers: &Headers,
    url: &str,
    range: Option<(u64, u64)>,
) -> Result<Vec<u8>, Failure> {
    require_http(url)?;
    let mut last = Failure::network("no attempt was made");
    for attempt in 0..SEGMENT_ATTEMPTS {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        let mut request = headers.apply(client.get(url), url);
        if let Some((len, offset)) = range {
            request = request.header(reqwest::header::RANGE, format!("bytes={}-{}", offset, offset + len - 1));
        }
        match request.send().await {
            Ok(response) if response.status().is_success() => match response.bytes().await {
                Ok(bytes) => return Ok(bytes.to_vec()),
                Err(e) => last = net_error(e),
            },
            Ok(response) => {
                let status = response.status();
                let failure = Failure::http(status.as_u16(), status.canonical_reason().unwrap_or(""));
                // A refusal will be the same on the next attempt.
                if status.is_client_error() {
                    return Err(failure);
                }
                last = failure;
            }
            Err(e) => last = net_error(e),
        }
    }
    Err(last)
}

async fn fetch_segment(
    client: &reqwest::Client,
    headers: &Headers,
    keys: &tokio::sync::Mutex<HashMap<String, [u8; 16]>>,
    segment: &manifest::Segment,
) -> Result<Vec<u8>, Failure> {
    let data = fetch_bytes(client, headers, &segment.url, segment.range).await?;
    let Some(key) = segment.key.as_ref() else {
        return Ok(data);
    };
    let uri = key
        .uri
        .as_deref()
        .ok_or_else(|| Failure::unsupported("an encrypted segment names no key"))?;
    let key_bytes = {
        let mut cache = keys.lock().await;
        match cache.get(uri) {
            Some(known) => *known,
            None => {
                let raw = fetch_bytes(client, headers, uri, None).await?;
                let fixed: [u8; 16] = raw
                    .as_slice()
                    .try_into()
                    .map_err(|_| Failure::unsupported("the key is not 16 bytes"))?;
                cache.insert(uri.to_string(), fixed);
                fixed
            }
        }
    };
    let iv = key.iv.unwrap_or_else(|| {
        let mut iv = [0u8; 16];
        iv[8..].copy_from_slice(&segment.sequence.to_be_bytes());
        iv
    });
    decrypt_segment(&data, &key_bytes, &iv)
}

/// AES-128-CBC with PKCS#7 padding, as `EXT-X-KEY:METHOD=AES-128` defines.
pub fn decrypt_segment(data: &[u8], key: &[u8; 16], iv: &[u8; 16]) -> Result<Vec<u8>, Failure> {
    use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
    cbc::Decryptor::<aes::Aes128>::new(key.into(), iv.into())
        .decrypt_padded_vec_mut::<Pkcs7>(data)
        .map_err(|_| Failure::unsupported("a segment did not decrypt with its key"))
}

// ---------------------------------------------------------------------------
// DASH and pages
// ---------------------------------------------------------------------------

async fn run_dash(app: &AppHandle, client: &reqwest::Client, req: &JobRequest) -> Result<Done, Failure> {
    require_http(&req.url)?;
    let mut refused = None;
    match get_text(client, &req.headers, &req.url).await {
        Ok(text) => {
            if let Some(system) = manifest::mpd_protection(&text) {
                return Err(Failure::drm(&system));
            }
        }
        Err(f) => refused = Some(f),
    }

    let mut last = match ffmpeg_tier(app, req, std::slice::from_ref(&req.url), false).await {
        Ok(done) => return Ok(done),
        Err(f) if f.is_final() => return Err(f),
        Err(f) => f,
    };
    if let Some(page) = &req.page_url {
        match ytdlp_tier(app, req, page).await {
            Ok(done) => return Ok(done),
            Err(f) if f.is_final() => return Err(f),
            Err(f) => last = f,
        }
    }
    Err(most_informative(refused, last))
}

async fn run_page(app: &AppHandle, req: &JobRequest) -> Result<Done, Failure> {
    require_http(&req.url)?;
    ytdlp_tier(app, req, &req.url).await
}

// ---------------------------------------------------------------------------
// Re-pointing a download at another file name
// ---------------------------------------------------------------------------

/// Gives the download a new extension (the container turned out to be another
/// one, or the stream is raw MPEG-TS), claiming the new name and releasing the
/// old. Returns the new final path.
fn retarget(app: &AppHandle, id: &str, dest: &Path, extension: &str) -> PathBuf {
    if dest.extension().is_some_and(|e| e.eq_ignore_ascii_case(extension)) {
        return dest.to_path_buf();
    }
    let Some(dir) = dest.parent() else {
        return dest.to_path_buf();
    };
    let stem = dest
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "video".to_string());
    let name = format!("{stem}.{extension}");
    let new_dest = unique_download_path(dir, &name);
    let _ = std::fs::remove_file(part_path(dest));
    let new_name = new_dest
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or(name);
    app.state::<DownloadsState>()
        .rename_target(id, new_dest.to_string_lossy().to_string(), new_name);
    new_dest
}

// ---------------------------------------------------------------------------
// ffmpeg
// ---------------------------------------------------------------------------

/// The arguments for one ffmpeg run. `container` is ffmpeg's muxer name.
fn ffmpeg_args(
    inputs: &[String],
    headers: &Headers,
    user_agent: &str,
    container: &str,
    out: &Path,
    cookie_allowed: bool,
) -> Vec<OsString> {
    let mut args: Vec<OsString> = Vec::new();
    let mut push = |parts: &[&str]| args.extend(parts.iter().map(OsString::from));
    push(&["-hide_banner", "-nostdin", "-loglevel", "error", "-nostats", "-progress", "pipe:1", "-y"]);

    let refs: Vec<&str> = inputs.iter().map(String::as_str).collect();
    let block = if cookie_allowed {
        headers.ffmpeg_block(&refs)
    } else {
        Headers { referer: headers.referer.clone(), origin: headers.origin.clone(), ..Headers::default() }
            .ffmpeg_block(&refs)
    };
    for input in inputs {
        push(&["-user_agent", user_agent]);
        if !block.is_empty() {
            push(&["-headers", &block]);
        }
        // `file:` and friends are left out on purpose: a playlist is page
        // content, and must not be able to name a file on this computer.
        push(&["-allowed_extensions", "ALL", "-protocol_whitelist", "http,https,tcp,tls,crypto"]);
        push(&["-i", input]);
    }
    if inputs.len() == 2 {
        // Picture from the first, sound from the second.
        push(&["-map", "0:v:0", "-map", "1:a:0"]);
    }
    push(&["-sn", "-dn", "-c", "copy", "-f", container]);
    args.push(out.as_os_str().to_os_string());
    args
}

enum FfmpegOutcome {
    Done(i64),
    WrongContainer,
    Failed(Failure),
}

/// What ffmpeg's last words mean.
fn failure_from_ffmpeg(lines: &[String]) -> Failure {
    let tail = lines.iter().rev().find(|l| !l.trim().is_empty()).map_or("", String::as_str);
    for line in lines {
        let lower = line.to_ascii_lowercase();
        for marker in ["server returned ", "http error "] {
            if let Some(at) = lower.find(marker) {
                let digits: String = lower[at + marker.len()..].chars().take_while(char::is_ascii_digit).collect();
                if let Ok(status) = digits.parse::<u16>() {
                    if (400..600).contains(&status) {
                        let reason = line[at + marker.len() + digits.len()..].trim().to_string();
                        return Failure::http(status, &reason);
                    }
                }
            }
        }
    }
    Failure::tool_failed("ffmpeg", tail)
}

fn needs_another_container(lines: &[String]) -> bool {
    lines.iter().any(|l| {
        let l = l.to_ascii_lowercase();
        l.contains("not currently supported in container") || l.contains("could not find tag for codec")
    })
}

async fn run_ffmpeg(
    app: &AppHandle,
    req: &JobRequest,
    ffmpeg: &Path,
    inputs: &[String],
    cookie_allowed: bool,
    container: &str,
    part: &Path,
) -> FfmpegOutcome {
    let user_agent = crate::user_agent::download_user_agent();
    let args = ffmpeg_args(inputs, &req.headers, &user_agent, container, part, cookie_allowed);
    let mut command = tools::command(ffmpeg);
    command
        .args(&args)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(e) => return FfmpegOutcome::Failed(Failure::tool_failed("ffmpeg", &e.to_string())),
    };

    let tail: Arc<parking_lot::Mutex<VecDeque<String>>> = Arc::default();
    if let Some(stderr) = child.stderr.take() {
        let tail = tail.clone();
        tauri::async_runtime::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let mut tail = tail.lock();
                tail.push_back(line);
                if tail.len() > 12 {
                    tail.pop_front();
                }
            }
        });
    }

    let mut progress = Progress::new(app, &req.id);
    let mut size = 0i64;
    if let Some(stdout) = child.stdout.take() {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(bytes) = line.strip_prefix("total_size=").and_then(|v| v.trim().parse::<i64>().ok()) {
                size = bytes;
                progress.report(size, None, false);
            }
        }
    }
    let status = child.wait().await;
    // The stderr reader ends with the pipe; give it a beat to drain.
    tokio::time::sleep(Duration::from_millis(50)).await;
    let lines: Vec<String> = tail.lock().iter().cloned().collect();

    match status {
        Ok(status) if status.success() => {
            let on_disk = std::fs::metadata(part).map(|m| m.len() as i64).unwrap_or(size);
            if on_disk == 0 {
                return FfmpegOutcome::Failed(Failure::tool_failed("ffmpeg", "wrote nothing"));
            }
            progress.report(on_disk, Some(on_disk), true);
            FfmpegOutcome::Done(on_disk)
        }
        Ok(_) if needs_another_container(&lines) => FfmpegOutcome::WrongContainer,
        Ok(_) => FfmpegOutcome::Failed(failure_from_ffmpeg(&lines)),
        Err(e) => FfmpegOutcome::Failed(Failure::tool_failed("ffmpeg", &e.to_string())),
    }
}

async fn ffmpeg_tier(
    app: &AppHandle,
    req: &JobRequest,
    inputs: &[String],
    cookie_allowed: bool,
) -> Result<Done, Failure> {
    for input in inputs {
        require_http(input)?;
    }
    let id = req.id.clone();
    let app_for_note = app.clone();
    let ffmpeg = tools::ensure(app, Tool::Ffmpeg, move || {
        note(&app_for_note, &id, Some(Tool::Ffmpeg.fetching_note()))
    })
    .await;
    note(app, &req.id, None);
    let ffmpeg = ffmpeg?;

    let mut dest = req.dest.clone();
    for (container, extension) in [("mp4", "mp4"), ("matroska", "mkv")] {
        dest = retarget(app, &req.id, &dest, extension);
        let part = part_path(&dest);
        match run_ffmpeg(app, req, &ffmpeg, inputs, cookie_allowed, container, &part).await {
            FfmpegOutcome::Done(bytes) => return Ok(Done { part, dest, bytes, cleanup: None }),
            FfmpegOutcome::WrongContainer => continue,
            FfmpegOutcome::Failed(f) => return Err(f),
        }
    }
    Err(Failure::tool_failed("ffmpeg", "no container could hold the stream's codecs"))
}

// ---------------------------------------------------------------------------
// yt-dlp
// ---------------------------------------------------------------------------

/// `DRIFT <downloaded> <total> <estimate>` lines from `--progress-template`.
fn parse_ytdlp_progress(line: &str) -> Option<(i64, Option<i64>)> {
    let mut parts = line.strip_prefix("DRIFT ")?.split_whitespace();
    let number = |s: Option<&str>| s.and_then(|v| v.parse::<f64>().ok()).map(|v| v as i64);
    let downloaded = number(parts.next())?;
    let total = number(parts.next()).or_else(|| number(parts.next()));
    Some((downloaded, total))
}

/// What yt-dlp's last `ERROR:` line means.
fn failure_from_ytdlp(error: &str) -> Failure {
    let lower = error.to_ascii_lowercase();
    if lower.contains("drm") {
        return Failure::drm("the site protects this video with DRM");
    }
    if let Some(at) = lower.find("http error ") {
        let digits: String = lower[at + 11..].chars().take_while(char::is_ascii_digit).collect();
        if let Ok(status) = digits.parse::<u16>() {
            return Failure::http(status, "");
        }
    }
    if lower.contains("unsupported url") || lower.contains("no video formats") {
        return Failure::no_stream(error);
    }
    Failure::tool_failed("ytdlp", error)
}

/// A Netscape cookie file for yt-dlp out of a `Cookie:` header, scoped to the
/// page's site — which, unlike a bare header, is also sent along when the page
/// calls another host of the same site.
pub fn netscape_cookie_file(header: &str, page_url: &str, expires: i64) -> Option<String> {
    let host = Url::parse(page_url).ok()?.host_str()?.to_ascii_lowercase();
    let domain = psl::domain_str(&host).unwrap_or(&host);
    let mut out = String::from("# Netscape HTTP Cookie File\n");
    let mut any = false;
    for pair in header.split(';') {
        let Some((name, value)) = pair.trim().split_once('=') else {
            continue;
        };
        if name.is_empty() || [name, value].iter().any(|s| s.chars().any(|c| c.is_control())) {
            continue;
        }
        out.push_str(&format!(".{domain}\tTRUE\t/\tFALSE\t{expires}\t{name}\t{value}\n"));
        any = true;
    }
    any.then_some(out)
}

/// Removes a file when it goes out of scope: the cookie file must not outlive
/// the job.
struct Shredder(Option<PathBuf>);

impl Drop for Shredder {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            let _ = std::fs::remove_file(path);
        }
    }
}

async fn ytdlp_tier(app: &AppHandle, req: &JobRequest, page_url: &str) -> Result<Done, Failure> {
    require_http(page_url)?;
    let id = req.id.clone();
    let app_for_note = app.clone();
    let ytdlp = tools::ensure(app, Tool::YtDlp, move || {
        note(&app_for_note, &id, Some(Tool::YtDlp.fetching_note()))
    })
    .await;
    note(app, &req.id, None);
    let ytdlp = ytdlp?;
    tools::refresh_ytdlp_if_stale(app, &ytdlp).await;

    // Merging picture and sound needs ffmpeg; a site that serves one file
    // does without, so failing to get it is not fatal here.
    let id = req.id.clone();
    let app_for_note = app.clone();
    let ffmpeg = tools::ensure(app, Tool::Ffmpeg, move || {
        note(&app_for_note, &id, Some(Tool::Ffmpeg.fetching_note()))
    })
    .await
    .ok();
    note(app, &req.id, None);

    let dir = req
        .dest
        .parent()
        .ok_or_else(|| Failure::disk("the download folder is unknown"))?
        .to_path_buf();
    let work = dir.join(format!(".drift-{}", req.id));
    tokio::fs::create_dir_all(&work)
        .await
        .map_err(|e| Failure::disk(&e.to_string()))?;

    let cookie_text = netscape_cookie_file(
        &req.page_cookie,
        page_url,
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64 + 86_400)
            .unwrap_or(0),
    );
    let mut cookie_guard = Shredder(None);
    let mut args: Vec<OsString> = [
        "--no-playlist",
        "--no-warnings",
        "--no-colors",
        "--no-mtime",
        "--windows-filenames",
        "--newline",
        "--progress",
    ]
    .iter()
    .map(OsString::from)
    .collect();
    args.extend(
        [
            "--progress-template",
            "download:DRIFT %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s",
            "--print",
            "after_move:DRIFTFILE %(filepath)s",
            "--merge-output-format",
            "mp4",
            "--user-agent",
            &crate::user_agent::download_user_agent(),
            "--referer",
            page_url,
            "-o",
        ]
        .iter()
        .map(OsString::from),
    );
    args.push(work.join("%(title).120B.%(ext)s").into_os_string());
    if let Some(parent) = ffmpeg.as_ref().and_then(|f| f.parent()) {
        args.push("--ffmpeg-location".into());
        args.push(parent.as_os_str().to_os_string());
    }
    if let Some(text) = cookie_text {
        let path = tools::tools_dir(app).join(format!("cookies-{}.txt", req.id));
        if std::fs::create_dir_all(tools::tools_dir(app)).is_ok() && std::fs::write(&path, text).is_ok() {
            cookie_guard.0 = Some(path.clone());
            args.push("--cookies".into());
            args.push(path.into_os_string());
        }
    }
    args.push("--".into());
    args.push(page_url.into());

    let mut command = tools::command(&ytdlp);
    command
        .args(&args)
        .current_dir(&work)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    let mut child = command
        .spawn()
        .map_err(|e| Failure::tool_failed("ytdlp", &e.to_string()))?;

    let last_error: Arc<parking_lot::Mutex<String>> = Arc::default();
    if let Some(stderr) = child.stderr.take() {
        let last_error = last_error.clone();
        tauri::async_runtime::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if let Some(error) = line.strip_prefix("ERROR:") {
                    *last_error.lock() = error.trim().to_string();
                }
            }
        });
    }

    let mut progress = Progress::new(app, &req.id);
    let mut produced: Option<PathBuf> = None;
    if let Some(stdout) = child.stdout.take() {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some((received, total)) = parse_ytdlp_progress(&line) {
                progress.report(received, total, false);
            } else if let Some(path) = line.strip_prefix("DRIFTFILE ") {
                produced = Some(PathBuf::from(path.trim()));
            }
        }
    }
    let status = child.wait().await;
    tokio::time::sleep(Duration::from_millis(50)).await;

    let fail = |failure: Failure| {
        let _ = std::fs::remove_dir_all(&work);
        failure
    };
    match status {
        Ok(s) if s.success() => {}
        Ok(_) => {
            let error = last_error.lock().clone();
            return Err(fail(failure_from_ytdlp(&error)));
        }
        Err(e) => return Err(fail(Failure::tool_failed("ytdlp", &e.to_string()))),
    }

    // `--print after_move:` names the file; fall back to the largest thing in
    // the work folder for a yt-dlp that did not.
    let produced = produced
        .filter(|p| p.is_file())
        .or_else(|| largest_file_in(&work))
        .ok_or_else(|| fail(Failure::no_stream("yt-dlp finished without a file")))?;
    let bytes = std::fs::metadata(&produced).map(|m| m.len() as i64).unwrap_or(0);
    let name = produced
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "video.mp4".to_string());

    // The name (and extension) are the site's to choose: take them.
    let dest = unique_download_path(&dir, &name);
    let _ = std::fs::remove_file(part_path(&req.dest));
    let _ = std::fs::remove_file(part_path(&dest));
    let final_name = dest
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or(name);
    app.state::<DownloadsState>()
        .rename_target(&req.id, dest.to_string_lossy().to_string(), final_name);
    Ok(Done { part: produced, dest, bytes, cleanup: Some(work) })
}

fn largest_file_in(dir: &Path) -> Option<PathBuf> {
    std::fs::read_dir(dir)
        .ok()?
        .filter_map(Result::ok)
        .filter(|e| e.path().extension().is_none_or(|x| x != "part" && x != "ytdl"))
        .filter_map(|e| Some((e.metadata().ok()?.len(), e.path())))
        .max_by_key(|(len, _)| *len)
        .map(|(_, path)| path)
}

// ---------------------------------------------------------------------------
// Talking to the tab: its cookies, and its own network stack
// ---------------------------------------------------------------------------

/// What the tab would send as `Cookie:` to `url`.
#[cfg(windows)]
pub async fn capture_cookies(app: &AppHandle, tab_id: &str, url: &str) -> String {
    let Some(webview) = app.get_webview(&crate::state::tab_state::tab_webview_label(tab_id)) else {
        return String::new();
    };
    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    let url = url.to_string();
    let sent = webview.with_webview(move |platform| match unsafe { platform.controller().CoreWebView2() } {
        Ok(core) => super::native::cookies_for(Some(&core), &url, move |header| {
            let _ = tx.send(header);
        }),
        Err(_) => {
            let _ = tx.send(String::new());
        }
    });
    if sent.is_err() {
        return String::new();
    }
    tokio::time::timeout(Duration::from_secs(5), rx)
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default()
}

#[cfg(not(windows))]
pub async fn capture_cookies(_app: &AppHandle, _tab_id: &str, _url: &str) -> String {
    String::new()
}

/// One DevTools Protocol call on the tab's page.
#[cfg(windows)]
async fn cdp(app: &AppHandle, tab_id: &str, method: &str, params: String) -> Result<serde_json::Value, String> {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows::core::HSTRING;

    let webview = app
        .get_webview(&crate::state::tab_state::tab_webview_label(tab_id))
        .ok_or("the tab is closed")?;
    let (tx, rx) = tokio::sync::oneshot::channel::<Result<String, String>>();
    let method = method.to_string();
    webview
        .with_webview(move |platform| {
            let Ok(core) = (unsafe { platform.controller().CoreWebView2() }) else {
                let _ = tx.send(Err("the page is not available".into()));
                return;
            };
            let mut tx = Some(tx);
            let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, response| {
                if let Some(tx) = tx.take() {
                    let _ = tx.send(match result {
                        Ok(()) => Ok(response),
                        Err(e) => Err(e.to_string()),
                    });
                }
                Ok(())
            }));
            let _ = unsafe {
                core.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from(params), &handler)
            };
        })
        .map_err(|e| e.to_string())?;
    let response = tokio::time::timeout(Duration::from_secs(60), rx)
        .await
        .map_err(|_| "the page did not answer".to_string())?
        .map_err(|_| "the page went away".to_string())??;
    serde_json::from_str(&response).map_err(|e| e.to_string())
}

/// Fetches a plain file with the *tab's* network stack: the browser's own TLS,
/// cookies and cache rules, which is what a site that turns `reqwest` away
/// (an anti-bot check keyed on the connection's fingerprint, a cookie bound to
/// it) will accept. Streams the body into `part`; returns the bytes written.
#[cfg(windows)]
pub async fn fetch_via_page(
    app: &AppHandle,
    tab_id: &str,
    url: &str,
    part: &Path,
    id: &str,
    file_name: &str,
) -> Result<i64, Failure> {
    use base64::Engine;

    let fail = |e: String| Failure::network(&e);
    let tree = cdp(app, tab_id, "Page.getFrameTree", "{}".into()).await.map_err(fail)?;
    let frame = tree["frameTree"]["frame"]["id"]
        .as_str()
        .ok_or_else(|| Failure::network("the page has no frame"))?
        .to_string();
    let loaded = cdp(
        app,
        tab_id,
        "Network.loadNetworkResource",
        serde_json::json!({
            "frameId": frame,
            "url": url,
            "options": { "disableCache": false, "includeCredentials": true }
        })
        .to_string(),
    )
    .await
    .map_err(fail)?;
    let resource = &loaded["resource"];
    let status = resource["httpStatusCode"].as_u64().unwrap_or(0) as u16;
    if resource["success"].as_bool() != Some(true) || !(200..300).contains(&status) {
        return Err(if status >= 400 {
            Failure::http(status, "")
        } else {
            Failure::network(resource["netErrorName"].as_str().unwrap_or("the page could not fetch it"))
        });
    }
    let header = |name: &str| {
        resource["headers"]
            .as_object()
            .and_then(|h| h.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)))
            .and_then(|(_, v)| v.as_str())
            .map(str::to_string)
    };
    if let Some(content_type) = header("content-type") {
        if is_html_masquerading(&content_type, file_name) {
            return Err(Failure::html(&content_type));
        }
    }
    let total = header("content-length").and_then(|v| v.parse::<i64>().ok());
    let handle = resource["stream"]
        .as_str()
        .ok_or_else(|| Failure::network("the page returned no stream"))?
        .to_string();

    let mut file = tokio::fs::File::create(part)
        .await
        .map_err(|e| Failure::disk(&e.to_string()))?;
    let mut written = 0i64;
    let mut progress = Progress::new(app, id);
    let outcome: Result<(), Failure> = async {
        loop {
            let chunk = cdp(
                app,
                tab_id,
                "IO.read",
                serde_json::json!({ "handle": handle, "size": 1_048_576 }).to_string(),
            )
            .await
            .map_err(fail)?;
            if let Some(data) = chunk["data"].as_str() {
                let bytes = if chunk["base64Encoded"].as_bool() == Some(true) {
                    base64::engine::general_purpose::STANDARD
                        .decode(data)
                        .map_err(|e| Failure::network(&e.to_string()))?
                } else {
                    data.as_bytes().to_vec()
                };
                file.write_all(&bytes).await.map_err(|e| Failure::disk(&e.to_string()))?;
                written += bytes.len() as i64;
                progress.report(written, total, false);
            }
            if chunk["eof"].as_bool() == Some(true) {
                return Ok(());
            }
        }
    }
    .await;
    let _ = cdp(app, tab_id, "IO.close", serde_json::json!({ "handle": handle }).to_string()).await;
    outcome?;
    file.flush().await.map_err(|e| Failure::disk(&e.to_string()))?;
    progress.report(written, Some(written), true);
    Ok(written)
}

#[cfg(not(windows))]
pub async fn fetch_via_page(
    _app: &AppHandle,
    _tab_id: &str,
    _url: &str,
    _part: &Path,
    _id: &str,
    _file_name: &str,
) -> Result<i64, Failure> {
    Err(Failure::network("fetching through the page is only available on Windows"))
}

// ---------------------------------------------------------------------------
// Starting one from the list of streams a tab has loaded
// ---------------------------------------------------------------------------

/// A variant of an HLS stream, as the panel lists it.
#[derive(Clone, Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProbeVariant {
    pub url: String,
    pub label: String,
    pub bandwidth: u64,
    pub height: Option<u32>,
}

/// What reading a stream's playlist turned up, for the panel.
#[derive(Clone, Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    /// `drm` or `unsupported`: the stream cannot be downloaded, and why.
    pub protection: Option<String>,
    pub variants: Vec<ProbeVariant>,
}

/// Reads a candidate's playlist (not its segments) to list its qualities and
/// to spot protection before anyone clicks.
pub async fn probe(app: &AppHandle, tab_id: &str, candidate: &MediaCandidate) -> Probe {
    if candidate.kind == MediaKind::Direct {
        return Probe::default();
    }
    let client = app.state::<DownloadManager>().client();
    let cookie = capture_cookies(app, tab_id, &candidate.url).await;
    let headers = Headers::new(candidate.referer.clone(), candidate.origin.clone(), cookie, &candidate.url);
    let Ok(text) = get_text(&client, &headers, &candidate.url).await else {
        return Probe::default();
    };
    match candidate.kind {
        MediaKind::Dash => Probe {
            protection: manifest::mpd_protection(&text).map(|_| "drm".to_string()),
            variants: Vec::new(),
        },
        _ => {
            let protection = manifest::hls_protection(&text).map(|p| match p {
                Protection::Drm(_) => "drm".to_string(),
                Protection::SampleAes => "unsupported".to_string(),
            });
            let mut variants = Url::parse(&candidate.url)
                .ok()
                .and_then(|base| manifest::parse_hls(&text, &base).ok())
                .map(|playlist| match playlist {
                    Playlist::Master { variants, .. } => variants
                        .into_iter()
                        .map(|v| ProbeVariant { label: v.label(), url: v.url, bandwidth: v.bandwidth, height: v.height })
                        .collect(),
                    Playlist::Media { .. } => Vec::new(),
                })
                .unwrap_or_default();
            variants.sort_by_key(|v: &ProbeVariant| std::cmp::Reverse((v.height.unwrap_or(0), v.bandwidth)));
            Probe { protection, variants }
        }
    }
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StartRequest {
    pub tab_id: String,
    /// A stream the tab loaded; absent for "this page".
    pub candidate_id: Option<String>,
    /// The quality chosen from a master playlist.
    pub variant_url: Option<String>,
    /// Hand the page to yt-dlp instead of a stream.
    #[serde(default)]
    pub page: bool,
    pub page_url: Option<String>,
    pub title: Option<String>,
    #[serde(default)]
    pub incognito: bool,
}

const RESERVED_NAMES: &[&str] = &[
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9", "lpt1",
    "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

/// A file name out of whatever a page called its video.
pub fn sanitize_file_name(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { ' ' } else { c })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut name: String = collapsed.chars().take(120).collect();
    name = name.trim_matches(|c: char| c == '.' || c == ' ').to_string();
    // The part before the first dot decides: `con.txt.mp4` is the console
    // device to Windows just as `con` is.
    let stem = name.split('.').next().unwrap_or("").trim_end().to_ascii_lowercase();
    if name.is_empty() || RESERVED_NAMES.contains(&stem.as_str()) {
        return "video".to_string();
    }
    name
}

fn extension_for(url: &str, content_type: &str) -> &'static str {
    let from_path = Url::parse(url)
        .ok()
        .and_then(|u| u.path().rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()));
    for known in ["mp4", "webm", "mkv", "mov", "m4v", "flv", "avi", "mp3", "m4a", "ogg", "opus", "wav", "flac"] {
        if from_path.as_deref() == Some(known) {
            return known;
        }
    }
    match content_type.split(';').next().unwrap_or("").trim() {
        "video/webm" => "webm",
        "video/x-matroska" => "mkv",
        "video/quicktime" => "mov",
        "audio/mpeg" => "mp3",
        "audio/mp4" | "audio/x-m4a" => "m4a",
        "audio/ogg" | "application/ogg" => "ogg",
        "audio/wav" | "audio/x-wav" => "wav",
        "audio/flac" => "flac",
        _ => "mp4",
    }
}

/// The name a stream is saved under: the page's title when there is one.
pub fn file_name_for(title: Option<&str>, url: &str, source: DownloadSource, content_type: &str) -> String {
    let extension = match source {
        DownloadSource::Direct => extension_for(url, content_type),
        _ => "mp4",
    };
    let stem = match title.map(sanitize_file_name).filter(|t| t != "video") {
        Some(title) => title,
        None => Url::parse(url)
            .ok()
            .and_then(|u| {
                u.path_segments()
                    .and_then(|mut s| s.next_back().map(str::to_string))
                    .filter(|s| !s.is_empty())
            })
            .map(|segment| {
                let decoded = percent_decode(&segment);
                let base = decoded.rsplit_once('.').map_or(decoded.as_str(), |(b, _)| b).to_string();
                sanitize_file_name(&base)
            })
            .unwrap_or_else(|| "video".to_string()),
    };
    format!("{stem}.{extension}")
}

fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(byte) = u8::from_str_radix(&text[i + 1..i + 3], 16) {
                out.push(byte);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Starts the download a person asked for from the panel. Returns its id.
pub async fn start(app: AppHandle, request: StartRequest) -> Result<String, String> {
    let sniffer = app.state::<MediaSniffer>();
    let (source, url, referer, origin, candidate_page, content_type) = if request.page {
        let page = request.page_url.clone().ok_or("no page to download")?;
        (DownloadSource::Page, page, None, None, None, String::new())
    } else {
        let id = request.candidate_id.as_deref().ok_or("no stream chosen")?;
        let candidate = sniffer
            .get(&request.tab_id, id)
            .ok_or("that stream is no longer on the page")?;
        let source = match candidate.kind {
            MediaKind::Direct => DownloadSource::Direct,
            MediaKind::Hls => DownloadSource::Hls,
            MediaKind::Dash => DownloadSource::Dash,
        };
        (
            source,
            candidate.url,
            candidate.referer,
            candidate.origin,
            Some(candidate.page_url),
            candidate.content_type,
        )
    };
    // Whatever the page said, only web addresses are fetched.
    require_http(&url).map_err(|_| "only http and https addresses can be downloaded".to_string())?;

    let page_url = request
        .page_url
        .clone()
        .filter(|u| require_http(u).is_ok())
        .or(candidate_page);
    // A request the browser sent without a `Referer` (a player on its own
    // page's origin often has none to report) is still asked for as if from
    // that page: hosts that check for one reject it otherwise.
    let origin_of_page = page_url
        .as_deref()
        .and_then(|p| Url::parse(p).ok())
        .map(|u| u.origin().ascii_serialization())
        .filter(|o| o != "null");
    let referer = referer.or_else(|| origin_of_page.as_ref().map(|o| format!("{o}/")));

    let directory = {
        let configured = app
            .state::<crate::settings::storage::SettingsState>()
            .settings
            .lock()
            .download_dir
            .clone();
        super::native::resolve_download_dir(&app, &configured)
    };
    let file_name = file_name_for(request.title.as_deref(), &url, source, &content_type);
    let dest = unique_download_path(&directory, &file_name);
    let final_name = dest
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or(file_name);

    let downloads = app.state::<DownloadsState>();
    let id = downloads.start(url.clone(), final_name, dest.to_string_lossy().to_string(), request.incognito);
    downloads.set_source(&id, source, page_url.clone());
    changed(&app);

    let cookie = capture_cookies(&app, &request.tab_id, &url).await;
    let page_cookie = match &page_url {
        Some(page) if host_of(page) != host_of(&url) => capture_cookies(&app, &request.tab_id, page).await,
        _ => cookie.clone(),
    };
    let manager = app.state::<DownloadManager>();
    manager.set_context(&id, origin.clone(), Some(request.tab_id.clone()));

    if source == DownloadSource::Direct {
        manager.start(app.clone(), id.clone(), url, dest, cookie, referer);
    } else {
        manager.start_job(
            app.clone(),
            JobRequest {
                id: id.clone(),
                source,
                headers: Headers::new(referer, origin, cookie, &url),
                url,
                page_url,
                page_cookie,
                variant_url: request.variant_url,
                dest,
            },
        );
    }
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_cookie_goes_only_to_its_own_host_and_below() {
        let h = Headers::new(None, None, "a=1".into(), "https://www.site.test/watch");
        assert_eq!(h.cookie_for("https://www.site.test/x.m3u8"), Some("a=1"));
        assert_eq!(h.cookie_for("https://cdn.www.site.test/seg"), Some("a=1"));
        assert_eq!(h.cookie_for("https://evil.test/seg"), None);
        assert_eq!(h.cookie_for("https://site.test/seg"), None, "a parent is not covered");
        assert_eq!(h.cookie_for("https://notwww.site.test.evil/seg"), None);
        assert_eq!(Headers::new(None, None, String::new(), "https://a.test/").cookie_for("https://a.test/"), None);
    }

    #[test]
    fn ffmpeg_gets_the_cookie_only_when_every_address_is_in_scope() {
        let h = Headers::new(
            Some("https://site.test/".into()),
            Some("https://site.test".into()),
            "a=1".into(),
            "https://site.test/",
        );
        let block = h.ffmpeg_block(&["https://site.test/a.m3u8", "https://site.test/b.m3u8"]);
        assert!(block.contains("Cookie: a=1\r\n") && block.contains("Referer: https://site.test/\r\n"));
        let mixed = h.ffmpeg_block(&["https://site.test/a.m3u8", "https://cdn.other.test/b.m3u8"]);
        assert!(!mixed.contains("Cookie"), "{mixed}");
        assert!(mixed.contains("Origin: https://site.test\r\n"));
    }

    #[test]
    fn a_header_value_cannot_smuggle_another_header() {
        let h = Headers::new(Some("https://a.test/\r\nX-Evil: 1".into()), None, String::new(), "https://a.test/");
        let block = h.ffmpeg_block(&[]);
        assert_eq!(block, "Referer: https://a.test/X-Evil: 1\r\n");
        assert_eq!(block.matches("\r\n").count(), 1);
    }

    #[test]
    fn ffmpeg_is_confined_to_the_web_and_given_each_input_its_headers() {
        let h = Headers::new(Some("https://site.test/".into()), None, "a=1".into(), "https://site.test/");
        let args: Vec<String> = ffmpeg_args(
            &["https://site.test/v.m3u8".into(), "https://site.test/a.m3u8".into()],
            &h,
            "UA",
            "mp4",
            Path::new("out.mp4.part"),
            true,
        )
        .iter()
        .map(|a| a.to_string_lossy().to_string())
        .collect();
        let joined = args.join(" ");
        assert_eq!(args.iter().filter(|a| *a == "-protocol_whitelist").count(), 2);
        assert!(joined.contains("http,https,tcp,tls,crypto"));
        assert!(!joined.contains("file"), "{joined}");
        assert_eq!(args.iter().filter(|a| *a == "-headers").count(), 2);
        assert!(joined.contains("-map 0:v:0 -map 1:a:0"));
        assert!(joined.ends_with("-f mp4 out.mp4.part"));

        let single: Vec<String> =
            ffmpeg_args(&["https://site.test/v.mpd".into()], &h, "UA", "matroska", Path::new("o"), false)
                .iter()
                .map(|a| a.to_string_lossy().to_string())
                .collect();
        assert!(!single.join(" ").contains("-map"));
        assert!(!single.join(" ").contains("Cookie"), "cookie withheld for DASH");
    }

    #[test]
    fn ffmpeg_refusals_are_read_as_statuses_and_the_rest_as_the_last_line() {
        let refused = vec![
            "[https @ 000001] HTTP error 403 Forbidden".to_string(),
            "Error opening input".to_string(),
        ];
        let f = failure_from_ffmpeg(&refused);
        assert_eq!(f.code, "http_403");

        let other = vec!["Invalid data found when processing input".to_string()];
        let f = failure_from_ffmpeg(&other);
        assert_eq!(f.code, "tool_failed_ffmpeg");
        assert_eq!(f.detail.as_deref(), Some("Invalid data found when processing input"));

        assert!(needs_another_container(&["Could not find tag for codec vp9 in stream #0".to_string()]));
        assert!(!needs_another_container(&other));
    }

    #[test]
    fn yt_dlp_progress_and_errors_are_read() {
        assert_eq!(parse_ytdlp_progress("DRIFT 1024 4096 NA"), Some((1024, Some(4096))));
        assert_eq!(parse_ytdlp_progress("DRIFT 1024 NA 8000.5"), Some((1024, Some(8000))));
        assert_eq!(parse_ytdlp_progress("DRIFT 5 NA NA"), Some((5, None)));
        assert_eq!(parse_ytdlp_progress("[download] 5%"), None);

        assert_eq!(failure_from_ytdlp("This video is DRM protected").code, "drm");
        assert_eq!(failure_from_ytdlp("unable to download: HTTP Error 403: Forbidden").code, "http_403");
        assert_eq!(failure_from_ytdlp("Unsupported URL: https://x.test").code, "no_stream");
        assert_eq!(failure_from_ytdlp("Sign in to confirm you're not a bot").code, "tool_failed_ytdlp");
    }

    #[test]
    fn the_cookie_file_is_scoped_to_the_site_and_skips_junk() {
        let text = netscape_cookie_file("a=1; b=x=y; =bad; novalue", "https://www.example.co.uk/watch", 99).unwrap();
        assert!(text.starts_with("# Netscape HTTP Cookie File\n"));
        assert!(text.contains(".example.co.uk\tTRUE\t/\tFALSE\t99\ta\t1\n"), "{text}");
        assert!(text.contains("\tb\tx=y\n"));
        assert_eq!(text.lines().count(), 3);
        assert_eq!(netscape_cookie_file("", "https://a.test/", 1), None);
        assert_eq!(netscape_cookie_file("a=1", "not a url", 1), None);
    }

    #[test]
    fn an_aes_128_segment_decrypts_and_damage_is_refused() {
        use aes::cipher::{block_padding::Pkcs7, BlockEncryptMut, KeyIvInit};
        let key = [7u8; 16];
        let iv = [9u8; 16];
        let plain = b"segment bytes that are longer than one block".to_vec();
        let sealed =
            cbc::Encryptor::<aes::Aes128>::new(&key.into(), &iv.into()).encrypt_padded_vec_mut::<Pkcs7>(&plain);
        assert_eq!(decrypt_segment(&sealed, &key, &iv).unwrap(), plain);
        assert!(decrypt_segment(&sealed[..5], &key, &iv).is_err());
    }

    #[test]
    fn file_names_are_safe_and_prefer_the_page_title() {
        assert_eq!(sanitize_file_name("My: \"clip\" / part 1?"), "My clip part 1");
        assert_eq!(sanitize_file_name("CON"), "video");
        assert_eq!(sanitize_file_name("con.txt"), "video");
        assert_eq!(sanitize_file_name("Nul.tar.gz"), "video");
        assert_eq!(sanitize_file_name("console log"), "console log");
        assert_eq!(sanitize_file_name("  ..  "), "video");
        assert_eq!(sanitize_file_name(&"x".repeat(300)).chars().count(), 120);

        assert_eq!(
            file_name_for(Some("Cool Video"), "https://c.test/a.m3u8", DownloadSource::Hls, ""),
            "Cool Video.mp4"
        );
        assert_eq!(
            file_name_for(None, "https://c.test/dl/movie%20one.webm", DownloadSource::Direct, "video/webm"),
            "movie one.webm"
        );
        assert_eq!(file_name_for(Some("T"), "https://c.test/stream", DownloadSource::Direct, "video/webm"), "T.webm");
        assert_eq!(file_name_for(None, "https://c.test/", DownloadSource::Page, ""), "video.mp4");
    }

    #[test]
    fn the_better_failure_is_the_servers_refusal_not_the_tools_giving_up() {
        let refusal = Failure::http(403, "Forbidden");
        let tool = Failure::tool_failed("ytdlp", "gave up");
        assert_eq!(most_informative(Some(refusal.clone()), tool.clone()), refusal);
        assert_eq!(most_informative(None, tool.clone()), tool);
        assert_eq!(most_informative(Some(Failure::tool_failed("ffmpeg", "x")), tool.clone()), tool);
    }
}
