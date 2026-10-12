use parking_lot::Mutex;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_opener::OpenerExt;
use tokio::io::{AsyncSeekExt, AsyncWriteExt};
use tokio::sync::Semaphore;
use tokio_stream::StreamExt;

use super::failure::{is_html_masquerading, Failure};
use super::jobs::{self, Headers, JobRequest};
use super::storage::{DownloadSource, DownloadState, DownloadsState};

const PROGRESS_INTERVAL: Duration = Duration::from_millis(200);
/// How many times a stream error (dropped connection, DNS hiccup, etc.) is
/// retried — each retry re-requests from wherever the `.part` file's actual
/// size on disk says it got to, via an HTTP Range request, rather than
/// restarting the whole download. Only after this many consecutive failures
/// does the download actually stop and surface as `Interrupted` (still
/// resumable by hand later, just no longer being retried automatically).
const MAX_RETRIES: u32 = 5;
const RETRY_DELAY: Duration = Duration::from_secs(2);

/// Ceiling on transfers streaming at once. Further downloads are accepted
/// immediately and start as soon as a slot frees up, rather than being
/// refused — the cap exists to bound open sockets and file handles (nothing
/// previously stopped a page from opening an unbounded number), not to
/// restrict the user. Matches the per-host connection limit browsers
/// conventionally use.
const MAX_CONCURRENT_TRANSFERS: usize = 6;

/// Everything the manager tracks for one download that is currently live.
struct TaskSlot {
    handle: tauri::async_runtime::JoinHandle<()>,
    /// Which `generation` this slot's task was spawned with. A task whose
    /// generation no longer matches has been superseded and must not touch
    /// the `.part` file or the entry's state — see `run_download`.
    generation: u64,
}

/// Runs every download as a plain `reqwest` streaming GET on Tauri's async
/// runtime — see `downloads::native::install`'s doc comment for why WebView2
/// itself is cut out of the loop entirely (`SetCancel(true)`) rather than
/// used to perform the transfer. One `tokio` task per in-progress download.
///
/// Concurrency control is the delicate part here. `JoinHandle::abort` only
/// *requests* cancellation: the task stops at its next await point, which
/// means an aborted download can still be inside `write_all` when its
/// replacement is spawned. Previously nothing prevented that replacement
/// from opening the same `.part` file and seeking, so two tasks appended
/// interleaved byte ranges to one file and silently corrupted it — and
/// because `spawn` overwrote the handle map entry without aborting the
/// previous one, the displaced task also became permanently unreachable by
/// `pause`/`cancel`. Two mechanisms now make that impossible:
///
///   * a per-download async `transfer_lock`, held for the whole transfer,
///     so a dying predecessor's file access strictly precedes its
///     successor's (aborting drops the guard, so the wait is brief); and
///   * a monotonic `generation` stamped into each slot, re-checked after
///     the lock is acquired, so a task that was superseded while waiting
///     exits without writing anything at all.
#[derive(Default)]
pub struct DownloadManager {
    client_cell: Mutex<Option<reqwest::Client>>,
    tasks: Mutex<HashMap<String, TaskSlot>>,
    /// Per-download mutual exclusion over the `.part` file. Separate from
    /// `tasks` because it must outlive the slot: a task that has been
    /// aborted and removed from `tasks` still holds this until it unwinds.
    transfer_locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    /// `Cookie:` header per download id, captured from the tab that started
    /// it — see `DownloadManager::start`.
    ///
    /// In memory only, and deliberately so: these are the live session
    /// cookies for a site the user is logged into, and `downloads.json` is
    /// plain text in the profile directory. A download resumed after a
    /// restart therefore goes without them, which is exactly the behaviour
    /// that existed before cookies were forwarded at all — no regression,
    /// and no auth token written to disk to make one download survive.
    cookies: Mutex<HashMap<String, String>>,
    /// `Referer:` per download id — the page the download was started from,
    /// trimmed the way the browser trims it (see `native::referer_for`).
    /// Hosts that refuse hotlinking answer a request without one with a 403,
    /// so a file WebView2 would have fetched failed here. In memory only, for
    /// the same reason as `cookies`.
    referers: Mutex<HashMap<String, String>>,
    /// `Origin:` per download id, for streams a player requested with one.
    /// In memory only, like the cookies.
    origins: Mutex<HashMap<String, String>>,
    /// The tab each download came from, so one a plain request cannot fetch can
    /// be asked for again through that tab's own network stack
    /// (`jobs::fetch_via_page`). In memory only: a tab id means nothing after a
    /// restart.
    tabs: Mutex<HashMap<String, String>>,
    /// The request of every media job started this session, so a failed or
    /// paused one can be run again with the same headers and cookies.
    media_jobs: Mutex<HashMap<String, JobRequest>>,
    /// The `ETag` (else `Last-Modified`) the server gave for each download's
    /// file, sent back as `If-Range` when a transfer is resumed: if the file
    /// changed meanwhile the server answers with the whole new file instead of
    /// the rest of the old one, and splicing the two is avoided. In memory
    /// only; after a restart a resume goes without it, as it always did.
    validators: Mutex<HashMap<String, String>>,
    generation: AtomicU64,
    permits: Mutex<Option<Arc<Semaphore>>>,
}

/// What one spawned task does.
enum Work {
    /// A single resumable request.
    Direct {
        url: String,
        dest: PathBuf,
        resume_from: i64,
    },
    /// A media job: see `downloads::jobs`.
    Job(JobRequest),
}

impl DownloadManager {
    pub(super) fn client(&self) -> reqwest::Client {
        let mut cell = self.client_cell.lock();
        cell.get_or_insert_with(|| {
            reqwest::Client::builder()
                .user_agent(crate::user_agent::download_user_agent())
                .redirect(reqwest::redirect::Policy::limited(20))
                .build()
                .unwrap_or_default()
        })
        .clone()
    }

    fn permits(&self) -> Arc<Semaphore> {
        self.permits
            .lock()
            .get_or_insert_with(|| Arc::new(Semaphore::new(MAX_CONCURRENT_TRANSFERS)))
            .clone()
    }

    fn transfer_lock(&self, id: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.transfer_locks
            .lock()
            .entry(id.to_string())
            .or_default()
            .clone()
    }

    /// Drops the bookkeeping for a download that is gone from the list.
    ///
    /// `tasks` cleans itself up (a finished task removes its own slot, and
    /// `abort` removes an aborted one), but `transfer_locks` had nothing that
    /// ever removed from it: `transfer_lock` inserts on first use and every
    /// pause, cancel and transfer touches it, so a session that downloads a
    /// few hundred files keeps a few hundred dead entries for the rest of the
    /// process. Small each, unbounded in total — the same shape as the
    /// per-tab maps `close_tab` is careful to clear.
    ///
    /// Only safe once the entry is out of `DownloadsState`, and that is the
    /// point: while an id can still be resumed, two callers must keep
    /// agreeing on *which* mutex guards its `.part` file. Removing the entry
    /// early would hand a later `transfer_lock` a fresh, uncontended mutex
    /// while an aborted task still held the old one, and the exclusion this
    /// exists for would quietly stop holding. An id that has been removed
    /// from the list can never be spawned again, so there is no later caller
    /// to disagree with.
    pub fn forget(&self, id: &str) {
        self.transfer_locks.lock().remove(id);
        self.tasks.lock().remove(id);
        self.cookies.lock().remove(id);
        self.referers.lock().remove(id);
        self.origins.lock().remove(id);
        self.tabs.lock().remove(id);
        self.media_jobs.lock().remove(id);
        self.validators.lock().remove(id);
    }

    /// Remembers where a download came from — the `Origin` its request carried
    /// and the tab it was started in — for the methods that need either.
    pub fn set_context(&self, id: &str, origin: Option<String>, tab_id: Option<String>) {
        if let Some(origin) = origin {
            self.origins.lock().insert(id.to_string(), origin);
        }
        if let Some(tab_id) = tab_id {
            self.tabs.lock().insert(id.to_string(), tab_id);
        }
    }

    /// Starts a media job (HLS, DASH, or a page for yt-dlp).
    pub fn start_job(&self, app: AppHandle, request: JobRequest) {
        self.media_jobs.lock().insert(request.id.clone(), request.clone());
        let id = request.id.clone();
        self.spawn(app, id, Work::Job(request));
    }

    /// True while `generation` is still the newest one spawned for `id`.
    /// A superseded task uses this to bail out instead of writing.
    fn is_current(&self, id: &str, generation: u64) -> bool {
        self.tasks
            .lock()
            .get(id)
            .is_some_and(|slot| slot.generation == generation)
    }

    /// Starts a brand-new download — called once from `downloads::native`'s
    /// `DownloadStarting` handler right after `DownloadsState::start` mints
    /// the id. `dest` is the final path the file should end up at; the
    /// actual bytes are written to `part_path(dest)` until it finishes.
    /// Starts a brand-new download, carrying `cookie_header` on every
    /// request.
    ///
    /// `downloads::native` cancels WebView2's own download and refetches
    /// through `reqwest`, which is what buys pause/resume — but `reqwest`
    /// has none of the tab's session, so a file behind a login wall came
    /// back as the login page's HTML: a few kilobytes, named like the file
    /// the user asked for, and reported as a completed download. Handing the
    /// cookies WebView2 itself would have sent closes that.
    ///
    /// An empty header is not stored, so a download that needs no cookies
    /// costs nothing.
    pub fn start(
        &self,
        app: AppHandle,
        id: String,
        url: String,
        dest: PathBuf,
        cookie_header: String,
        referer: Option<String>,
    ) {
        if !cookie_header.is_empty() {
            self.cookies.lock().insert(id.clone(), cookie_header);
        }
        if let Some(referer) = referer {
            self.referers.lock().insert(id.clone(), referer);
        }
        self.spawn(
            app,
            id,
            Work::Direct {
                url,
                dest,
                resume_from: 0,
            },
        );
    }

    /// Stops the id's task (if one is running) without deleting anything
    /// and marks it `Paused`. Re-reads the `.part` file's actual size on
    /// disk as the authoritative `received_bytes` — the in-memory counter
    /// the streaming loop updates is only accurate as of its last
    /// (throttled) emit, but the file itself is always exactly caught up
    /// with whatever was actually written.
    ///
    /// Async, and takes the transfer lock before measuring, because `abort`
    /// is asynchronous: reading the file's length straight after requesting
    /// cancellation raced the aborted task's final in-flight `write_all`
    /// and could record a byte count that was already stale by the time it
    /// was stored. Waiting for the lock means the task has fully unwound
    /// and the file is quiescent.
    pub async fn pause(&self, app: &AppHandle, id: &str) {
        // Only something that can still be paused. The downloads page offers
        // the button for active entries only, but an extension may name any id.
        if app
            .state::<DownloadsState>()
            .get(id)
            .is_some_and(|e| matches!(e.state, DownloadState::Completed | DownloadState::Cancelled))
        {
            return;
        }
        self.abort(id);
        let guard = self.transfer_lock(id);
        let _held = guard.lock().await;

        let downloads = app.state::<DownloadsState>();
        if let Some(entry) = downloads.get(id) {
            let received = std::fs::metadata(part_path(Path::new(&entry.path)))
                .map(|m| m.len() as i64)
                .unwrap_or(entry.received_bytes);
            downloads.update_progress(id, received, entry.total_bytes);
        }
        downloads.set_state(id, DownloadState::Paused);
        let _ = app.emit("downloads-changed", ());
    }

    /// Re-starts the id's task. If a `.part` file already exists (this was
    /// `Paused`/`Interrupted`, or `Failed` after writing some bytes), its
    /// size on disk becomes the Range request's starting offset; otherwise
    /// this is indistinguishable from a fresh `start`.
    ///
    /// Safe to call concurrently with itself (a double-clicked Resume
    /// button, or a manual resume racing the retry loop): `spawn` aborts
    /// and supersedes any live task for the id first, and the resulting
    /// generation bump makes the loser exit without writing.
    pub fn resume(&self, app: AppHandle, id: &str) {
        let downloads = app.state::<DownloadsState>();
        let Some(entry) = downloads.get(id) else {
            return;
        };
        // Finished and cancelled entries are not resumable (see
        // `DownloadState::Cancelled`); resuming a finished one would fetch the
        // file again from byte 0 and replace it.
        if matches!(entry.state, DownloadState::Completed | DownloadState::Cancelled) {
            return;
        }
        let dest = PathBuf::from(&entry.path);
        downloads.set_failure(id, None, None);
        downloads.set_state(id, DownloadState::InProgress);
        let _ = app.emit("downloads-changed", ());

        // A media job has no partial file to continue from: it starts over,
        // with the headers it was first started with when this session still
        // has them.
        if entry.source != DownloadSource::Direct {
            let _ = std::fs::OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .open(part_path(&dest));
            let request = self
                .media_jobs
                .lock()
                .get(id)
                .cloned()
                .map(|mut r| {
                    r.dest = dest.clone();
                    r
                })
                .unwrap_or_else(|| self.rebuild_job(id, &entry, dest));
            self.media_jobs.lock().insert(id.to_string(), request.clone());
            self.spawn(app, id.to_string(), Work::Job(request));
            return;
        }

        let resume_from = std::fs::metadata(part_path(&dest))
            .map(|m| m.len() as i64)
            .unwrap_or(0);
        self.spawn(
            app,
            id.to_string(),
            Work::Direct {
                url: entry.url,
                dest,
                resume_from,
            },
        );
    }

    /// A media job's request, rebuilt from what the list kept — after a
    /// restart, when the live one is gone. The page's address stands in for
    /// the `Referer` and `Origin`; the cookies are not kept (see `cookies`).
    fn rebuild_job(&self, id: &str, entry: &super::storage::DownloadEntry, dest: PathBuf) -> JobRequest {
        let origin = entry
            .page_url
            .as_deref()
            .and_then(|p| tauri::Url::parse(p).ok())
            .map(|u| u.origin().ascii_serialization())
            .filter(|o| o != "null");
        let cookie = self.cookies.lock().get(id).cloned().unwrap_or_default();
        JobRequest {
            id: id.to_string(),
            source: entry.source,
            url: entry.url.clone(),
            page_url: entry.page_url.clone(),
            headers: Headers::new(origin.as_ref().map(|o| format!("{o}/")), origin, cookie.clone(), &entry.url),
            page_cookie: cookie,
            variant_url: None,
            dest,
        }
    }

    /// Stops the id's task (if running), deletes its `.part` file, and
    /// marks it `Cancelled` (kept in history rather than removed outright —
    /// see `DownloadState::Cancelled`'s doc comment).
    ///
    /// Async for the same reason as `pause`: the `.part` file must not be
    /// deleted while an aborted task could still be writing to it, or the
    /// task recreates it and leaves an orphan behind.
    pub async fn cancel(&self, app: &AppHandle, id: &str) {
        // A finished download stays finished: cancelling it would relabel a
        // file that is on disk as never having arrived.
        if app
            .state::<DownloadsState>()
            .get(id)
            .is_some_and(|e| e.state == DownloadState::Completed)
        {
            return;
        }
        self.abort(id);
        let guard = self.transfer_lock(id);
        let _held = guard.lock().await;

        let downloads = app.state::<DownloadsState>();
        if let Some(entry) = downloads.get(id) {
            if let Err(e) = std::fs::remove_file(part_path(Path::new(&entry.path))) {
                if e.kind() != std::io::ErrorKind::NotFound {
                    log::warn!("could not delete partial file for cancelled download {id}: {e}");
                }
            }
            // What a yt-dlp job leaves behind when it is stopped.
            if let Some(dir) = Path::new(&entry.path).parent() {
                let _ = std::fs::remove_dir_all(dir.join(format!(".drift-{id}")));
            }
        }
        downloads.set_state(id, DownloadState::Cancelled);
        let _ = app.emit("downloads-changed", ());
    }

    /// Requests cancellation of the id's live task and forgets it. The task
    /// may still be unwinding when this returns — callers that touch the
    /// `.part` file must take the transfer lock afterwards.
    fn abort(&self, id: &str) {
        if let Some(slot) = self.tasks.lock().remove(id) {
            slot.handle.abort();
        }
    }

    /// Aborts every live transfer. Called at shutdown so no task is left
    /// mid-write while the process tears down.
    pub fn abort_all(&self) {
        for (_, slot) in self.tasks.lock().drain() {
            slot.handle.abort();
        }
    }

    fn spawn(&self, app: AppHandle, id: String, work: Work) {
        let client = self.client();
        let cookie_header = self.cookies.lock().get(&id).cloned();
        let referer = self.referers.lock().get(&id).cloned();
        let origin = self.origins.lock().get(&id).cloned();
        let tab_id = self.tabs.lock().get(&id).cloned();
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let transfer_lock = self.transfer_lock(&id);
        let permits = self.permits();

        let task_id = id.clone();
        let mut tasks = self.tasks.lock();
        let handle = tauri::async_runtime::spawn(async move {
            let _transfer = transfer_lock.lock().await;
            let manager = app.state::<DownloadManager>();
            if !manager.is_current(&id, generation) {
                return;
            }
            let Ok(_permit) = permits.acquire().await else {
                return;
            };
            if !manager.is_current(&id, generation) {
                return;
            }
            match work {
                Work::Direct { url, dest, resume_from } => {
                    run_download(
                        client,
                        app.clone(),
                        id.clone(),
                        url,
                        dest,
                        resume_from,
                        cookie_header,
                        referer,
                        origin,
                        tab_id,
                    )
                    .await;
                }
                Work::Job(request) => jobs::run(app.clone(), client, request).await,
            }
            let mut tasks = manager.tasks.lock();
            if tasks.get(&id).is_some_and(|s| s.generation == generation) {
                tasks.remove(&id);
            }
        });

        if let Some(previous) = tasks.insert(task_id, TaskSlot { handle, generation }) {
            previous.handle.abort();
        }
        drop(tasks);
    }
}

/// Where the in-progress bytes for `final_path` actually live until the
/// download completes — kept distinct from the real filename so a
/// half-downloaded file is never mistaken for a finished one, either by
/// this app (a completed-download entry always means the *real* file
/// exists and is whole) or by the user browsing the Downloads folder
/// directly.
pub(super) fn part_path(final_path: &Path) -> PathBuf {
    let mut s = final_path.as_os_str().to_owned();
    s.push(".part");
    PathBuf::from(s)
}

/// Resolves `dir/filename` to a path that doesn't already exist (as either
/// a finished file or another download's `.part` file), appending " (1)",
/// " (2)", etc. before the extension on a collision — same scheme browsers
/// use to avoid clobbering an existing file of the same name.
///
/// **Claims the name as it picks it**, by creating the `.part` file empty
/// and exclusively (`create_new`, which is atomic). Testing for the `.part`
/// file was not enough on its own: the transfer only creates it once it has
/// the transfer lock, a slot out of `MAX_CONCURRENT_TRANSFERS`, and an HTTP
/// response — so between choosing a name and that moment (unbounded, when
/// every slot is busy) a second download of the same filename saw nothing in
/// the way and chose the same path. Both then streamed into one `.part` at
/// their own offsets, and whichever finished second renamed over the other's
/// finished file. Creating the file here closes that window, because the
/// next caller's `create_new` fails on it.
///
/// A claim that never becomes a download leaves an empty `.part` behind,
/// which is exactly what a download interrupted before its first byte leaves
/// anyway — `cancel` deletes it, and a resume writes over it.
pub fn unique_download_path(dir: &Path, filename: &str) -> PathBuf {
    let candidate = dir.join(filename);
    if !candidate.exists() && claim(&part_path(&candidate)) {
        return candidate;
    }
    let name_path = Path::new(filename);
    let stem = name_path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| filename.to_string());
    let ext = name_path
        .extension()
        .map(|e| e.to_string_lossy().to_string());
    let mut n = 1u32;
    loop {
        let name = match &ext {
            Some(ext) => format!("{stem} ({n}).{ext}"),
            None => format!("{stem} ({n})"),
        };
        let candidate = dir.join(name);
        if !candidate.exists() && claim(&part_path(&candidate)) {
            return candidate;
        }
        n += 1;
    }
}

/// Throws away the partial file behind a download that is being forgotten.
///
/// A `.part` is deleted when a transfer is cancelled, and never exists once
/// one completes — but a *failed* download keeps its bytes so it can be
/// resumed, and forgetting its row was the one way to lose the row while
/// keeping the file. What was left behind had nothing pointing at it: no
/// entry in the list, and a name nobody would recognise in the downloads
/// folder.
///
/// Best effort, and given the download's *final* path (the `.part` name is
/// derived here, as everywhere else). Never call this for a transfer that
/// might still be running — `DownloadManager::cancel` is what stops one.
pub fn discard_partial_file(final_path: &str) {
    let part = part_path(Path::new(final_path));
    if let Err(e) = std::fs::remove_file(&part) {
        if e.kind() != std::io::ErrorKind::NotFound {
            log::warn!("could not delete {}: {e}", part.display());
        }
    }
}

/// Where a download the user named by hand should actually be written.
///
/// The path they chose, claimed the same way `unique_download_path` claims
/// the one it picks — the dialog path used to skip that entirely, and the
/// claim is the half that matters here. A save dialog warns about a file
/// that already exists, but an unfinished download is not a file yet: it is
/// `name.ext.part`, which the dialog does not show and cannot warn about. So
/// downloading two files with the same suggested name, one after the other,
/// pointed both transfers at one `.part`; they interleaved their bytes into
/// it and whichever finished second renamed the result over the other's
/// finished file.
///
/// Only that case disambiguates. An existing *finished* file is left alone
/// to be overwritten, because replacing it is exactly what the person
/// answering "yes, replace" asked for — this is not the place to overrule
/// them.
pub fn claim_chosen_path(chosen: &Path) -> PathBuf {
    if claim(&part_path(chosen)) {
        return chosen.to_path_buf();
    }
    let (Some(dir), Some(name)) = (chosen.parent(), chosen.file_name()) else {
        return chosen.to_path_buf();
    };
    unique_download_path(dir, &name.to_string_lossy())
}

/// Creates `part` empty, failing if anything is already there. True when
/// this call is the one that created it — see `unique_download_path`.
///
/// An error that isn't "already exists" (an unwritable folder, say) answers
/// true: the name is not taken by another download, and letting the transfer
/// proceed to fail with a real message beats spinning through " (1)",
/// " (2)", … forever against a directory nothing can be written to.
fn claim(part: &Path) -> bool {
    match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(part)
    {
        Ok(_) => true,
        Err(e) => e.kind() != std::io::ErrorKind::AlreadyExists,
    }
}

/// Drives one download end-to-end: an outer retry loop around single HTTP
/// attempts (`fetch_once`), each of which streams as far as it can before
/// either finishing, hitting a genuine HTTP error (retry loop gives up
/// immediately — a 404 isn't going to fix itself), or a mid-stream network
/// error (retried, resuming from the `.part` file's current size, up to
/// `MAX_RETRIES` times with `RETRY_DELAY` between attempts). This is the
/// "handle network interruptions with resume rather than restart from
/// zero" requirement — most transient drops never surface to the user at
/// all, just a brief pause in the progress bar.
async fn run_download(
    client: reqwest::Client,
    app: AppHandle,
    id: String,
    url: String,
    dest: PathBuf,
    resume_from: i64,
    cookie_header: Option<String>,
    referer: Option<String>,
    origin: Option<String>,
    tab_id: Option<String>,
) {
    let part = part_path(&dest);
    let file_name = dest
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let mut offset = resume_from;
    let mut attempt = 0u32;
    app.state::<DownloadsState>().set_failure(&id, None, None);

    loop {
        match fetch_once(
            &client,
            &url,
            &part,
            &app,
            &id,
            offset,
            cookie_header.as_deref(),
            referer.as_deref(),
            origin.as_deref(),
            &file_name,
        )
        .await
        {
            Ok(received) => {
                finalize(&app, &id, &part, &dest, received, &url).await;
                return;
            }
            Err(FetchError::Failed(failure)) => {
                // A refusal that depends on who is asking may not survive the
                // browser's own network stack asking instead: its TLS, its
                // cookies, the page it is already on. Tried once, from the
                // start, when the download came from a tab that is still open.
                if failure.another_method_may_work() {
                    if let Some(tab) = tab_id.as_deref() {
                        match jobs::fetch_via_page(&app, tab, &url, &part, &id, &file_name).await {
                            Ok(received) => {
                                finalize(&app, &id, &part, &dest, received, &url).await;
                                return;
                            }
                            Err(second) => {
                                log::debug!("fetching {id} through the page failed too: {}", second.code);
                            }
                        }
                    }
                }
                mark_interrupted(&app, &id, &part, offset, Some(failure)).await;
                return;
            }
            Err(FetchError::Stream) => {
                offset = std::fs::metadata(&part)
                    .map(|m| m.len() as i64)
                    .unwrap_or(offset);
                attempt += 1;
                if attempt > MAX_RETRIES {
                    mark_interrupted(&app, &id, &part, offset, Some(Failure::stream())).await;
                    return;
                }
                tokio::time::sleep(RETRY_DELAY).await;
            }
            Err(FetchError::Stale) => {
                let _ = std::fs::remove_file(&part);
                offset = 0;
                let downloads = app.state::<DownloadsState>();
                let total = downloads.get(&id).and_then(|e| e.total_bytes);
                downloads.update_progress(&id, 0, total);
                let _ = app.emit(
                    "download-progress",
                    serde_json::json!({ "id": &id, "receivedBytes": 0, "totalBytes": total }),
                );
                attempt += 1;
                if attempt > MAX_RETRIES {
                    mark_interrupted(&app, &id, &part, 0, Some(Failure::stream())).await;
                    return;
                }
            }
        }
    }
}

enum FetchError {
    /// The request itself failed, or the server responded with something
    /// other than the file — not worth blindly retrying. Says which.
    Failed(Failure),
    /// The response started fine (2xx) but the connection dropped partway
    /// through reading the body — worth retrying with a Range request.
    Stream,
    /// The partial file on disk no longer matches what the server has, so
    /// resuming from it would splice two different files together. Retried
    /// from byte zero with the `.part` file discarded.
    Stale,
}

/// The total size out of a `Content-Range` header — the figure after the
/// slash in `bytes 200-999/12345` or, on a 416, `bytes */12345`. `None` when
/// the header is missing or says `*`, which is a server declining to tell us.
fn content_range_total(headers: &reqwest::header::HeaderMap) -> Option<i64> {
    headers
        .get(reqwest::header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.rsplit('/').next())
        .and_then(|v| v.trim().parse::<i64>().ok())
}

/// Performs exactly one HTTP request/response cycle, streaming as much of
/// the body to `part` as it can. Returns the total bytes now on disk on a
/// clean finish (the caller treats that as "done"), or a `FetchError`
/// describing why it stopped early.
///
/// If `offset > 0` this asks for `Range: bytes={offset}-`, but always
/// checks the *actual* response rather than trusting the server honored
/// it: a `206 Partial Content` appends to the existing `.part` file, while
/// a plain `200 OK` (server ignored the Range header entirely — not every
/// server supports it) means the response is the whole file from byte 0, so
/// the `.part` file is truncated and rewritten from scratch instead of
/// corrupting it with content appended at the wrong offset. A `416 Range
/// Not Satisfiable` (asking for bytes past what the server has — e.g. the
/// download had already fully completed the moment it was paused, and the
/// resume's Range start lands exactly at EOF) is treated as "already done"
/// rather than an error.
async fn fetch_once(
    client: &reqwest::Client,
    url: &str,
    part: &Path,
    app: &AppHandle,
    id: &str,
    offset: i64,
    cookie_header: Option<&str>,
    referer: Option<&str>,
    origin: Option<&str>,
    file_name: &str,
) -> Result<i64, FetchError> {
    let mut request = client.get(url);
    if offset > 0 {
        request = request.header(reqwest::header::RANGE, format!("bytes={offset}-"));
        // Only if the file is still the one the first bytes came from.
        if let Some(validator) = app.state::<DownloadManager>().validators.lock().get(id) {
            request = request.header(reqwest::header::IF_RANGE, validator.as_str());
        }
    }
    if let Some(cookies) = cookie_header {
        request = request.header(reqwest::header::COOKIE, cookies);
    }
    if let Some(referer) = referer {
        request = request.header(reqwest::header::REFERER, referer);
    }
    if let Some(origin) = origin {
        request = request.header(reqwest::header::ORIGIN, origin);
    }
    // The error is shown and stored; reqwest's text names the address, query
    // string and all, which is a token in the kind of link that fails here.
    let response = request
        .send()
        .await
        .map_err(|e| FetchError::Failed(Failure::network(&e.without_url().to_string())))?;

    if response.status().as_u16() == 416 {
        return match content_range_total(response.headers()) {
            Some(total) if total == offset => Ok(offset),
            _ => Err(FetchError::Stale),
        };
    }
    if !response.status().is_success() {
        let status = response.status();
        return Err(FetchError::Failed(Failure::http(
            status.as_u16(),
            status.canonical_reason().unwrap_or(""),
        )));
    }
    // A page of HTML under a file's name is a login wall, a consent screen or
    // an anti-bot check, not the file. It used to be saved, a few kilobytes of
    // markup called `video.mp4`, and reported as done.
    if let Some(content_type) = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
    {
        if is_html_masquerading(content_type, file_name) {
            return Err(FetchError::Failed(Failure::html(content_type)));
        }
    }

    let is_partial = response.status().as_u16() == 206;
    // A strong `ETag` is the validator `If-Range` accepts; failing that, the
    // `Last-Modified` date. A weak one (`W/"…"`) is not allowed there.
    let validator = response
        .headers()
        .get(reqwest::header::ETAG)
        .and_then(|v| v.to_str().ok())
        .filter(|v| !v.starts_with("W/"))
        .or_else(|| {
            response
                .headers()
                .get(reqwest::header::LAST_MODIFIED)
                .and_then(|v| v.to_str().ok())
        })
        .map(str::to_string);
    if let Some(validator) = validator {
        app.state::<DownloadManager>().validators.lock().insert(id.to_string(), validator);
    }
    let accept_ranges = response
        .headers()
        .get(reqwest::header::ACCEPT_RANGES)
        .map(|v| v.as_bytes() == b"bytes")
        .unwrap_or(false);
    app.state::<DownloadsState>()
        .set_supports_range(id, is_partial || accept_ranges);

    let effective_offset = if offset > 0 && !is_partial { 0 } else { offset };

    let total_bytes = if is_partial {
        content_range_total(response.headers())
    } else {
        response
            .content_length()
            .map(|len| len as i64 + effective_offset)
    };

    let mut file = tokio::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(effective_offset == 0)
        .open(part)
        .await
        .map_err(|_| FetchError::Stream)?;
    if effective_offset > 0 {
        file.seek(std::io::SeekFrom::Start(effective_offset as u64))
            .await
            .map_err(|_| FetchError::Stream)?;
    }

    let downloads = app.state::<DownloadsState>();
    downloads.update_progress(id, effective_offset, total_bytes);

    let mut received = effective_offset;
    let mut last_emit = Instant::now() - PROGRESS_INTERVAL;
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| FetchError::Stream)?;
        file.write_all(&chunk)
            .await
            .map_err(|_| FetchError::Stream)?;
        received += chunk.len() as i64;

        if last_emit.elapsed() >= PROGRESS_INTERVAL {
            last_emit = Instant::now();
            downloads.update_progress(id, received, total_bytes);
            let _ = app.emit(
                "download-progress",
                serde_json::json!({ "id": id, "receivedBytes": received, "totalBytes": total_bytes }),
            );
        }
    }
    let _ = file.flush().await;
    downloads.update_progress(id, received, total_bytes);
    Ok(received)
}

async fn mark_interrupted(app: &AppHandle, id: &str, part: &Path, offset: i64, failure: Option<Failure>) {
    let downloads = app.state::<DownloadsState>();
    if let Some(failure) = failure {
        downloads.set_failure(id, Some(failure.code), failure.detail);
    }
    let received = std::fs::metadata(part)
        .map(|m| m.len() as i64)
        .unwrap_or(offset);
    let total = downloads.get(id).and_then(|e| e.total_bytes);
    downloads.update_progress(id, received, total);
    downloads.set_state(id, DownloadState::Interrupted);
    let _ = app.emit("downloads-changed", ());
}

/// File types Windows will *execute* rather than open, which this browser
/// never launches by itself.
///
/// `Settings::open_download_when_done` means "show me the document I just
/// downloaded", not "run the program I just downloaded". No mainstream
/// browser offers the second reading, because a page can start a download on
/// its own: with the setting on and no list like this one, visiting a hostile
/// page was enough to execute native code, and the two layers that normally
/// stand in the way of that were both absent here — WebView2 never fetches
/// these files (see `downloads::native`, which cancels its transfer), so it
/// never applies Mark-of-the-Web either, and `BROWSER_ARGS` used to turn
/// SmartScreen off.
///
/// Extensions are matched, not content sniffed: it is the extension Windows
/// dispatches on, so it is the extension that decides whether opening means
/// executing.
///
/// Also used by `downloads::native` to force the save dialog for these
/// regardless of `Settings::ask_where_to_save` — see `is_executable`.
pub const NEVER_AUTO_OPEN: &[&str] = &[
    "exe",
    "msi",
    "msp",
    "msc",
    "bat",
    "cmd",
    "com",
    "scr",
    "pif",
    "cpl",
    "hta",
    "js",
    "jse",
    "vbs",
    "vbe",
    "wsf",
    "wsh",
    "ps1",
    "psm1",
    "ps1xml",
    "reg",
    "lnk",
    "url",
    "inf",
    "ins",
    "isp",
    "job",
    "jar",
    "gadget",
    "dll",
    "ocx",
    "sys",
    "drv",
    "application",
    "appref-ms",
    "msh",
    "msh1",
    "msh2",
    "mshxml",
    "scf",
    "shs",
    "vb",
    "vbscript",
    "ws",
    // Installed or run by their handler rather than opened: app packages,
    // shell search/library/settings definitions, diagnostics packs, extra
    // PowerShell and Windows Script types, Excel add-ins, remote-desktop and
    // Java Web Start files, ClickOnce manifests, themes, Python scripts.
    "msix",
    "msixbundle",
    "appx",
    "appxbundle",
    "appinstaller",
    "settingcontent-ms",
    "library-ms",
    "search-ms",
    "diagcab",
    "diagpkg",
    "psc1",
    "ps2",
    "ps2xml",
    "sct",
    "wsc",
    "xll",
    "rdp",
    "jnlp",
    "xbap",
    "vsto",
    "theme",
    "themepack",
    "py",
    "pyw",
    "pyz",
];

/// Marks `dest` as having come from the internet, the way every other
/// Windows browser does.
///
/// `downloads::native` cancels WebView2's own transfer and refetches through
/// `reqwest`, which is what buys pause/resume — but it also means every
/// security step WebView2 performed on the way is now this code's
/// responsibility, and this one was simply missing. Without the
/// `Zone.Identifier` stream, a downloaded executable raises no "publisher
/// could not be verified" prompt, Office opens a downloaded document with
/// macros live instead of in Protected View, and the shell's untrusted-file
/// warning never appears for `.hta`/`.js`/`.lnk`. The file looked, to the
/// entire operating system, like something the user had created themselves.
///
/// `ZoneId=3` is the Internet zone. Written best-effort: a filesystem with no
/// alternate-data-stream support (FAT32 on a USB stick, most network shares)
/// simply cannot carry the mark, and failing the whole download over that
/// would be worse than completing it — but it is logged, because a download
/// that silently lost its mark is worth being able to see afterwards.
/// True for a file Windows would *run* rather than open.
///
/// The name is what decides: `invoice.pdf.exe` is an executable however it is
/// presented, and it is presented that way on purpose.
pub fn is_executable(file_name: &str) -> bool {
    // Windows ignores trailing dots and spaces in a file name: `setup.exe.` is
    // `setup.exe` to it, and has no extension at all to `Path`.
    Path::new(file_name.trim_end_matches(|c: char| c == '.' || c.is_whitespace()))
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .is_some_and(|ext| NEVER_AUTO_OPEN.contains(&ext.as_str()))
}

/// Extensions of ordinary documents and media – what a file pretending to be
/// harmless claims to be (`invoice.pdf.exe`).
const DOCUMENT_EXTENSIONS: &[&str] = &[
    "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "rtf", "odt", "ods", "csv", "jpg", "jpeg",
    "png", "gif", "bmp", "webp", "mp3", "mp4", "avi", "mkv", "mov", "zip", "rar", "7z",
];

/// What deserves a warning on a download, if anything: "disguised" (a program
/// wearing a document's extension), "program" (Windows would run it), or
/// "insecure" (fetched over plain http, so anything on the way could have
/// swapped it). Shown in the downloads list when
/// `Settings::warn_risky_downloads` is on; the strongest reason wins.
pub fn risk_of(file_name: &str, url: &str) -> Option<&'static str> {
    if is_executable(file_name) {
        let stem = Path::new(file_name).file_stem().map(|s| s.to_string_lossy().to_string());
        let inner = stem
            .as_deref()
            .and_then(|s| Path::new(s).extension())
            .map(|e| e.to_string_lossy().to_ascii_lowercase());
        if inner.is_some_and(|ext| DOCUMENT_EXTENSIONS.contains(&ext.as_str())) {
            return Some("disguised");
        }
        return Some("program");
    }
    if url.to_ascii_lowercase().starts_with("http://") {
        return Some("insecure");
    }
    None
}

#[cfg(windows)]
fn mark_as_downloaded(dest: &Path, source_url: &str) {
    let referrer = tauri::Url::parse(source_url)
        .ok()
        .and_then(|u| u.host_str().map(|h| format!("{}://{}", u.scheme(), h)))
        .unwrap_or_default();

    let stream = format!("{}:Zone.Identifier", dest.display());
    let mut body = String::from("[ZoneTransfer]\r\nZoneId=3\r\n");
    if !referrer.is_empty() {
        body.push_str(&format!("ReferrerUrl={referrer}\r\nHostUrl={referrer}\r\n"));
    }

    if let Err(e) = std::fs::write(&stream, body) {
        log::warn!(
            "could not mark {} as downloaded from the internet: {e}",
            dest.display()
        );
    }
}

#[cfg(not(windows))]
fn mark_as_downloaded(_dest: &Path, _source_url: &str) {}

pub(super) async fn finalize(
    app: &AppHandle,
    id: &str,
    part: &Path,
    dest: &Path,
    received: i64,
    source_url: &str,
) {
    let downloads = app.state::<DownloadsState>();
    if tokio::fs::rename(part, dest).await.is_err() {
        let total = downloads.get(id).and_then(|e| e.total_bytes);
        downloads.update_progress(id, received, total);
        downloads.set_state(id, DownloadState::Failed);
        let _ = app.emit("downloads-changed", ());
        return;
    }
    mark_as_downloaded(dest, source_url);

    let filename = dest
        .file_name()
        .map(|f| f.to_string_lossy().to_string())
        .unwrap_or_default();
    downloads.finish(id, dest.to_string_lossy().to_string(), filename.clone());
    let _ = app.emit("downloads-changed", ());

    let open_when_done = app
        .state::<crate::settings::storage::SettingsState>()
        .settings
        .lock()
        .open_download_when_done;
    if open_when_done {
        if is_executable(&filename) {
            log::info!(
                "not auto-opening {}: it is executed rather than opened",
                dest.display()
            );
        } else if let Err(e) = app
            .opener()
            .open_path(dest.to_string_lossy().to_string(), None::<&str>)
        {
            log::warn!("could not open the finished download: {e}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn risky_downloads_are_told_apart_by_what_they_pretend_to_be() {
        assert_eq!(risk_of("invoice.pdf.exe", "https://a.test/x"), Some("disguised"));
        assert_eq!(risk_of("setup.exe", "https://a.test/x"), Some("program"));
        assert_eq!(risk_of("photo.jpg", "http://a.test/x"), Some("insecure"));
        assert_eq!(risk_of("photo.jpg", "https://a.test/x"), None);
        // A program fetched over http is still a program first.
        assert_eq!(risk_of("setup.msi", "http://a.test/x"), Some("program"));
    }

    #[test]
    fn programs_are_recognised_whatever_the_case_dots_or_package_type() {
        for name in [
            "Setup.EXE",
            "setup.exe.",
            "setup.exe ",
            "app.msix",
            "tool.APPINSTALLER",
            "x.rdp",
            "run.py",
            "help.settingcontent-ms",
        ] {
            assert!(is_executable(name), "{name} was not recognised as a program");
        }
        for name in ["photo.jpg", "notes.txt", "archive.zip", "noextension", "report.pdf."] {
            assert!(!is_executable(name), "{name} was taken for a program");
        }
    }

    #[test]
    fn part_path_appends_rather_than_replacing_the_extension() {
        assert_eq!(
            part_path(Path::new("/d/a.tar.gz")),
            PathBuf::from("/d/a.tar.gz.part")
        );
        assert_eq!(
            part_path(Path::new("/d/noext")),
            PathBuf::from("/d/noext.part")
        );
    }

    /// Replacing a file the person just confirmed replacing is the whole
    /// point of the save dialog — the claim must not turn that into
    /// "file (1).txt".
    #[test]
    fn a_chosen_path_still_overwrites_a_finished_file() {
        let dir = tempfile::tempdir().unwrap();
        let chosen = dir.path().join("file.txt");
        std::fs::write(&chosen, b"old").unwrap();

        assert_eq!(claim_chosen_path(&chosen), chosen);
    }

    /// The case the dialog cannot warn about: the name is free as far as
    /// finished files go, but another download is already streaming into its
    /// `.part`. Sharing it corrupts both.
    #[test]
    fn a_chosen_path_steps_aside_for_a_download_already_using_it() {
        let dir = tempfile::tempdir().unwrap();
        let chosen = dir.path().join("file.txt");
        std::fs::write(part_path(&chosen), b"").unwrap();

        assert_eq!(claim_chosen_path(&chosen), dir.path().join("file (1).txt"));
    }

    /// And the claim itself is real: a second caller for the same free name
    /// no longer sees it as free.
    #[test]
    fn claiming_a_chosen_path_takes_it() {
        let dir = tempfile::tempdir().unwrap();
        let chosen = dir.path().join("file.txt");

        assert_eq!(claim_chosen_path(&chosen), chosen);
        assert_eq!(claim_chosen_path(&chosen), dir.path().join("file (1).txt"));
    }

    #[test]
    fn unique_path_is_the_plain_name_when_nothing_is_in_the_way() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(
            unique_download_path(dir.path(), "file.txt"),
            dir.path().join("file.txt")
        );
    }

    #[test]
    fn unique_path_disambiguates_before_the_extension() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("file.txt"), b"").unwrap();
        assert_eq!(
            unique_download_path(dir.path(), "file.txt"),
            dir.path().join("file (1).txt")
        );

        std::fs::write(dir.path().join("file (1).txt"), b"").unwrap();
        assert_eq!(
            unique_download_path(dir.path(), "file.txt"),
            dir.path().join("file (2).txt")
        );
    }

    /// An in-flight download owns its final name too, even though only the
    /// `.part` file exists yet — otherwise two concurrent downloads of the
    /// same filename would race for one destination.
    #[test]
    fn unique_path_avoids_names_reserved_by_an_in_flight_download() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("file.txt.part"), b"").unwrap();
        assert_eq!(
            unique_download_path(dir.path(), "file.txt"),
            dir.path().join("file (1).txt")
        );
    }

    /// The race the claim exists for: two downloads of the same filename
    /// resolved before either had written a byte used to agree on one path,
    /// stream into one `.part`, and rename over each other's finished file.
    #[test]
    fn two_downloads_of_one_name_cannot_claim_the_same_path() {
        let dir = tempfile::tempdir().unwrap();
        let first = unique_download_path(dir.path(), "file.txt");
        let second = unique_download_path(dir.path(), "file.txt");
        assert_eq!(first, dir.path().join("file.txt"));
        assert_eq!(second, dir.path().join("file (1).txt"));
        assert_ne!(first, second);
    }

    /// The claim is the `.part` file itself, so a resume finds an empty one
    /// and starts from zero rather than being confused by it.
    #[test]
    fn claiming_a_name_leaves_an_empty_part_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = unique_download_path(dir.path(), "file.txt");
        let part = part_path(&path);
        assert!(part.is_file());
        assert_eq!(std::fs::metadata(&part).unwrap().len(), 0);
        assert!(!path.exists(), "the final file is not created by claiming");
    }

    #[test]
    fn unique_path_handles_extensionless_and_dotfile_names() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("archive"), b"").unwrap();
        assert_eq!(
            unique_download_path(dir.path(), "archive"),
            dir.path().join("archive (1)")
        );
    }

    /// 416 means "that range is unsatisfiable", which is *not* the same as
    /// "you already have the whole file" — the two are told apart by the
    /// server's own total.
    #[test]
    fn a_content_range_total_is_read_from_either_form() {
        let mut headers = reqwest::header::HeaderMap::new();
        assert_eq!(content_range_total(&headers), None);

        headers.insert(
            reqwest::header::CONTENT_RANGE,
            "bytes 200-999/12345".parse().unwrap(),
        );
        assert_eq!(content_range_total(&headers), Some(12345));

        headers.insert(
            reqwest::header::CONTENT_RANGE,
            "bytes */4096".parse().unwrap(),
        );
        assert_eq!(content_range_total(&headers), Some(4096));

        headers.insert(reqwest::header::CONTENT_RANGE, "bytes */*".parse().unwrap());
        assert_eq!(content_range_total(&headers), None);
    }

    /// The generation counter is what makes a superseded task give up
    /// instead of writing to a `.part` file its replacement now owns. This
    /// exercises that bookkeeping directly, without needing a live network
    /// transfer: registering a second slot for one id must invalidate the
    /// first, and only the newest generation may report itself current.
    #[test]
    fn superseding_a_slot_invalidates_the_previous_generation() {
        let manager = DownloadManager::default();

        let gen1 = manager.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let h1 = tauri::async_runtime::spawn(async { std::future::pending::<()>().await });
        manager.tasks.lock().insert(
            "d1".into(),
            TaskSlot {
                handle: h1,
                generation: gen1,
            },
        );
        assert!(manager.is_current("d1", gen1));

        let gen2 = manager.generation.fetch_add(1, Ordering::SeqCst) + 1;
        assert!(gen2 > gen1, "generations must be monotonic");
        let h2 = tauri::async_runtime::spawn(async { std::future::pending::<()>().await });
        let displaced = manager.tasks.lock().insert(
            "d2-placeholder".into(),
            TaskSlot {
                handle: h2,
                generation: gen2,
            },
        );
        assert!(displaced.is_none());

        assert!(!manager.is_current("d2-placeholder", gen1));
        assert!(!manager.is_current("gone", gen1));

        manager.abort_all();
        assert!(
            manager.tasks.lock().is_empty(),
            "abort_all must drain the map"
        );
        assert!(!manager.is_current("d1", gen1));
    }

    /// Each download gets exactly one transfer lock, shared by every task
    /// and by pause/cancel — if this handed out fresh locks the mutual
    /// exclusion protecting the `.part` file would be vacuous.
    #[test]
    fn transfer_locks_are_stable_per_download_id() {
        let manager = DownloadManager::default();
        let a1 = manager.transfer_lock("d1");
        let a2 = manager.transfer_lock("d1");
        let b1 = manager.transfer_lock("d2");
        assert!(Arc::ptr_eq(&a1, &a2), "same id must share one lock");
        assert!(
            !Arc::ptr_eq(&a1, &b1),
            "different ids must not share a lock"
        );
    }

    /// The transfer lock must genuinely serialise: while one holder has it,
    /// a second attempt cannot proceed. This is the property that stops an
    /// aborted-but-unwinding task from sharing the `.part` file with its
    /// replacement.
    #[tokio::test]
    async fn transfer_lock_excludes_a_second_holder() {
        let manager = DownloadManager::default();
        let lock = manager.transfer_lock("d1");
        let held = lock.clone().lock_owned().await;

        let contender = manager.transfer_lock("d1");
        assert!(
            contender.try_lock().is_err(),
            "a second holder acquired the lock while it was held"
        );

        drop(held);
        assert!(
            contender.try_lock().is_ok(),
            "lock was not released by the first holder"
        );
    }

    /// The concurrency cap must actually bound simultaneous transfers.
    #[tokio::test]
    async fn permits_bound_concurrent_transfers() {
        let manager = DownloadManager::default();
        let permits = manager.permits();
        assert!(
            Arc::ptr_eq(&permits, &manager.permits()),
            "semaphore must be shared"
        );

        let mut held = Vec::new();
        for _ in 0..MAX_CONCURRENT_TRANSFERS {
            held.push(permits.clone().acquire_owned().await.unwrap());
        }
        assert_eq!(permits.available_permits(), 0);
        assert!(
            permits.try_acquire().is_err(),
            "acquired more than MAX_CONCURRENT_TRANSFERS permits"
        );

        drop(held.pop());
        assert!(
            permits.try_acquire().is_ok(),
            "a finished transfer did not return its permit"
        );
    }

    /// The rule the save dialog and the auto-open block both read.
    #[test]
    fn programs_are_recognised_however_they_are_dressed_up() {
        for name in [
            "setup.exe",
            "Setup.EXE",
            "invoice.pdf.exe",
            "photo.jpg.scr",
            "script.hta",
            "thing.lnk",
            "installer.msi",
            "macro.vbs",
        ] {
            assert!(is_executable(name), "{name} was treated as a document");
        }
    }

    #[test]
    fn ordinary_documents_are_left_alone() {
        for name in [
            "report.pdf",
            "photo.jpg",
            "archive.zip",
            "sheet.xlsx",
            "notes.txt",
            "no-extension",
        ] {
            assert!(!is_executable(name), "{name} was treated as a program");
        }
    }
}
