use std::path::Path;

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;
use webview2_com::take_pwstr;
use webview2_com::DownloadStartingEventHandler;
use webview2_com::GetCookiesCompletedHandler;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, ICoreWebView2DownloadOperation, ICoreWebView2DownloadStartingEventArgs,
    ICoreWebView2_2, ICoreWebView2_4, COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED,
    COREWEBVIEW2_DOWNLOAD_STATE_INTERRUPTED,
};
use webview2_com::{BytesReceivedChangedEventHandler, StateChangedEventHandler};
use windows::core::{Interface, HSTRING, PWSTR};

use super::manager::{claim_chosen_path, is_executable, unique_download_path, DownloadManager};
use super::storage::DownloadsState;
use crate::settings::storage::SettingsState;

/// Hooks WebView2's `DownloadStarting` event (via `ICoreWebView2_4`, called
/// once per tab webview from `commands::tabs::create_tab`) purely to learn
/// *that* a download started and grab its URL/suggested filename — then
/// hands the whole thing off to `downloads::manager::DownloadManager`,
/// which performs the actual transfer itself via `reqwest` instead of
/// letting WebView2 do it.
///
/// `args.SetCancel(true)` is what makes that handoff total: WebView2 never
/// fetches the resource at all once this returns, so there's no
/// `ICoreWebView2DownloadOperation` competing with our own transfer for the
/// same bytes, and no native download UI to separately suppress. This is
/// the standard documented pattern for a WebView2 app that wants to own its
/// downloads completely (as opposed to `SetHandled(true)`, which is for
/// apps that just want to customize the destination/UI while still letting
/// WebView2 perform the actual network transfer — the previous version of
/// this file used that approach, but it has no pause/resume/range-request
/// support at all, which is why this rewrite exists).
///
/// The tab's cookies are forwarded, which is what makes a download from
/// behind a login wall fetch the file rather than the login page. WebView2's
/// own transfer would have carried them; `reqwest` has no session of its
/// own, so they are read from `ICoreWebView2_2::CookieManager` and handed to
/// the manager — see `cookies_for` below and
/// `DownloadManager::start`.
pub fn install(webview2: &ICoreWebView2, app: AppHandle, incognito: bool, tab_id: Option<String>) {
    let Ok(webview2_4) = webview2.cast::<ICoreWebView2_4>() else {
        return;
    };

    let handler = DownloadStartingEventHandler::create(Box::new(move |sender, args| {
        let Some(args) = args else {
            return Ok(());
        };
        let Ok(operation) = (unsafe { args.DownloadOperation() }) else {
            return Ok(());
        };

        let url = {
            let mut uri = PWSTR::null();
            let _ = unsafe { operation.Uri(&mut uri) };
            take_pwstr(uri)
        };

        let suggested = {
            let mut path = PWSTR::null();
            let _ = unsafe { args.ResultFilePath(&mut path) };
            take_pwstr(path)
        };
        let suggested_name = Path::new(&suggested)
            .file_name()
            .map(|f| f.to_string_lossy().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "download".to_string());

        // The page the download was started from, for the `Referer` the
        // transfer below has to send itself (see `referer_for`).
        let referer = sender.as_ref().and_then(|webview| {
            let mut source = PWSTR::null();
            unsafe { webview.Source(&mut source) }.ok()?;
            referer_for(&take_pwstr(source), &url)
        });

        // A `blob:` or `data:` URL names bytes that exist only inside the
        // page -- what a web app hands over when it generates a file (an
        // export, an edited image, a document built in the tab). Nothing
        // outside the page can fetch one, so the transfer below failed for
        // every such download. WebView2 performs those itself.
        // The same for a download that answers a POST (a form that returns
        // a file: a report, an export, a signed document): fetching the URL
        // again with a GET gets a different response, often an error page
        // saved under the file's name.
        if !(url.starts_with("http://") || url.starts_with("https://"))
            || was_non_get_request(&url)
        {
            begin_in_page(&app, &args, &operation, &url, &suggested_name, incognito);
            return Ok(());
        }

        let _ = unsafe { args.SetCancel(true) };

        // WebView2 can announce one download twice (a page that clicks its
        // link as well as navigating to it, a redirect that restarts it), and
        // each announcement used to open its own save dialog. The second one
        // is already cancelled above; it just must not start another transfer.
        if is_repeat_start(tab_id.as_deref(), &url) {
            return Ok(());
        }

        // Everything below runs once the tab's cookies for this URL are in
        // hand. `GetCookies` is asynchronous and this handler is not, and
        // the two are reconciled by continuing inside the completion
        // callback rather than by pumping the message loop here — pumping
        // reentrantly from inside a WebView2 event handler invites exactly
        // the reentrancy this codebase already hit once in
        // `commands::window` (a blocking call inside the loop the webview
        // needs to make progress). Nothing is waiting on this handler: the
        // download was cancelled a line ago, so the only cost of continuing
        // late is that the transfer starts a few milliseconds later.
        let app_for_cookies = app.clone();
        let url_for_download = url.clone();
        let tab_for_download = tab_id.clone();
        cookies_for(sender.as_ref(), &url, move |cookie_header| {
            let url = url_for_download;
            let tab_id = tab_for_download;
            let (dir, ask) = {
                let settings = app_for_cookies.state::<SettingsState>();
                let settings = settings.settings.lock();
                (settings.download_dir.clone(), settings.ask_where_to_save)
            };
            let downloads_dir = resolve_download_dir(&app_for_cookies, &dir);

            // A program always gets the dialog, whatever the setting says.
            //
            // "Don't ask where to save" is a convenience about *filing*: it
            // means documents land in the downloads folder without a
            // question. It was never meant to mean "run anything a page
            // hands me without telling me", and a silent drive-by download
            // of `invoice.pdf.exe` is exactly what it turned into. The
            // dialog is the one moment the file's real name is put in front
            // of somebody before it is on their disk.
            let executable = is_executable(&suggested_name);
            if ask || executable {
                let app_for_dialog = app_for_cookies.clone();
                let default_dir = downloads_dir.clone();
                let name = suggested_name.clone();
                let url_for_dialog = url.clone();
                let referer_for_dialog = referer.clone();
                let tab_for_dialog = tab_id.clone();
                app_for_cookies
                    .dialog()
                    .file()
                    .set_file_name(&suggested_name)
                    .set_directory(&default_dir)
                    .save_file(move |chosen| {
                        let Some(chosen) = chosen else { return };
                        let Ok(path) = chosen.into_path() else { return };
                        let path = claim_chosen_path(&path);
                        begin(
                            &app_for_dialog,
                            url_for_dialog,
                            path,
                            name,
                            incognito,
                            cookie_header,
                            referer_for_dialog,
                            tab_for_dialog,
                        );
                    });
                return;
            }

            let target = unique_download_path(&downloads_dir, &suggested_name);
            begin(
                &app_for_cookies,
                url.clone(),
                target,
                suggested_name.clone(),
                incognito,
                cookie_header,
                referer,
                tab_id,
            );
        });

        Ok(())
    }));

    let mut token = 0i64;
    let _ = unsafe { webview2_4.add_DownloadStarting(&handler, &mut token) };
}

/// Downloads announced a moment ago, per tab and address.
static RECENT_STARTS: std::sync::Mutex<Vec<(String, String, std::time::Instant)>> =
    std::sync::Mutex::new(Vec::new());

/// How long a second announcement of the same address counts as the same
/// download rather than a deliberate second click.
const REPEAT_START_WINDOW: std::time::Duration = std::time::Duration::from_secs(3);

/// True when this tab announced this address within `REPEAT_START_WINDOW`.
fn is_repeat_start(tab_id: Option<&str>, url: &str) -> bool {
    let tab = tab_id.unwrap_or_default();
    let mut recent = RECENT_STARTS.lock().unwrap_or_else(|e| e.into_inner());
    recent.retain(|(.., at)| at.elapsed() < REPEAT_START_WINDOW);
    if recent.iter().any(|(t, u, _)| t == tab && u == url) {
        return true;
    }
    recent.push((tab.to_string(), url.to_string(), std::time::Instant::now()));
    false
}

/// Whether `tab_id` has just handed a download over. WebView2 reports the
/// navigation it cancelled for that as aborted, and `error_page` must not show
/// "connection aborted" for a file that is in fact downloading. Matched on the
/// tab alone: after a redirect the download's address is not the one the
/// navigation started with.
pub fn download_just_started(tab_id: &str) -> bool {
    RECENT_STARTS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .any(|(t, _, at)| t == tab_id && at.elapsed() < REPEAT_START_WINDOW)
}

/// Addresses recently requested with something other than GET (a form's
/// POST, mostly), newest last, as the ad filter sees requests go out.
static NON_GET_REQUESTS: std::sync::Mutex<std::collections::VecDeque<(String, std::time::Instant)>> =
    std::sync::Mutex::new(std::collections::VecDeque::new());

/// How long a POST counts as the one a download answers.
const NON_GET_WINDOW: std::time::Duration = std::time::Duration::from_secs(120);

pub fn note_non_get_request(url: &str) {
    let mut recent = NON_GET_REQUESTS.lock().unwrap_or_else(|e| e.into_inner());
    recent.retain(|(u, _)| u != url);
    recent.push_back((url.to_string(), std::time::Instant::now()));
    while recent.len() > 64 {
        recent.pop_front();
    }
}

fn was_non_get_request(url: &str) -> bool {
    NON_GET_REQUESTS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .any(|(u, at)| u == url && at.elapsed() < NON_GET_WINDOW)
}

/// Lets WebView2 save a download whose bytes live in the page (`blob:`,
/// `data:`), into the downloads folder, and mirrors its progress into the
/// downloads list the same way `DownloadManager` does for everything else.
///
/// No save dialog here, whatever `ask_where_to_save` says: answering one
/// needs the event's deferral held across threads, and these files are the
/// kind that is wanted where downloads always go. A program is the exception
/// that rule exists for; see the first check below.
fn begin_in_page(
    app: &AppHandle,
    args: &ICoreWebView2DownloadStartingEventArgs,
    operation: &ICoreWebView2DownloadOperation,
    url: &str,
    suggested_name: &str,
    incognito: bool,
) {
    // A program is left to WebView2's own download flyout -- nothing set,
    // nothing handled -- which names the file and runs SmartScreen on it
    // before anything is kept, rather than being saved without a word.
    if is_executable(suggested_name) {
        return;
    }
    let dir = app
        .state::<SettingsState>()
        .settings
        .lock()
        .download_dir
        .clone();
    let target = unique_download_path(&resolve_download_dir(app, &dir), suggested_name);
    if unsafe { args.SetResultFilePath(&HSTRING::from(target.as_os_str())) }.is_err() {
        return;
    }
    // Our list takes the place of WebView2's own download flyout.
    let _ = unsafe { args.SetHandled(true) };

    let filename = target
        .file_name()
        .map(|f| f.to_string_lossy().to_string())
        .unwrap_or_else(|| suggested_name.to_string());
    let path = target.to_string_lossy().to_string();
    // A `data:` URL is the whole file; the list keeps only what kind it was.
    let recorded_url = if url.starts_with("data:") {
        url.split([',', ';']).next().unwrap_or("data:").to_string()
    } else {
        url.to_string()
    };
    let id = app
        .state::<DownloadsState>()
        .start(recorded_url, filename.clone(), path.clone(), incognito);
    app.state::<DownloadsState>().mark_by_engine(&id);
    let _ = app.emit("downloads-changed", ());

    let app_for_bytes = app.clone();
    let id_for_bytes = id.clone();
    let bytes = BytesReceivedChangedEventHandler::create(Box::new(move |sender, _| {
        if let Some(op) = sender {
            let (mut received, mut total) = (0i64, 0i64);
            let _ = unsafe { op.BytesReceived(&mut received) };
            let _ = unsafe { op.TotalBytesToReceive(&mut total) };
            let total = (total > 0).then_some(total);
            app_for_bytes
                .state::<DownloadsState>()
                .update_progress(&id_for_bytes, received, total);
            let _ = app_for_bytes.emit(
                "download-progress",
                serde_json::json!({ "id": &id_for_bytes, "receivedBytes": received, "totalBytes": total }),
            );
        }
        Ok(())
    }));
    let app_for_state = app.clone();
    let state = StateChangedEventHandler::create(Box::new(move |sender, _| {
        let Some(op) = sender else { return Ok(()) };
        let mut now = Default::default();
        let _ = unsafe { op.State(&mut now) };
        let downloads = app_for_state.state::<DownloadsState>();
        if now == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED {
            downloads.finish(&id, path.clone(), filename.clone());
        } else if now == COREWEBVIEW2_DOWNLOAD_STATE_INTERRUPTED {
            downloads.set_state(&id, super::storage::DownloadState::Failed);
        } else {
            return Ok(());
        }
        let _ = app_for_state.emit("downloads-changed", ());
        Ok(())
    }));
    let mut token = 0i64;
    unsafe {
        let _ = operation.add_BytesReceivedChanged(&bytes, &mut token);
        let _ = operation.add_StateChanged(&state, &mut token);
    }
}

/// Reads the cookies WebView2 would itself have sent for `url`, formatted as
/// a `Cookie:` header value, and hands them to `next`.
///
/// The URL is passed to `GetCookies` rather than filtering afterwards, so
/// WebView2 applies its own domain, path, `Secure` and `HttpOnly` rules —
/// the same ones its own download would have used. Getting that wrong by
/// hand is how a cookie meant for one host ends up sent to another.
///
/// `next` is always called, with an empty string when there is no cookie
/// manager (an older runtime), when the call fails, or when the site simply
/// set none. A download that needs no cookies must not be held up by one
/// that could not be read.
#[cfg(windows)]
pub(super) fn cookies_for(webview2: Option<&ICoreWebView2>, url: &str, next: impl FnOnce(String) + 'static) {
    let mut next = Some(next);
    let mut hand_over = move |header: String| {
        if let Some(next) = next.take() {
            next(header);
        }
    };

    let Some(webview2) = webview2 else {
        hand_over(String::new());
        return;
    };
    let Ok(webview2_2) = webview2.cast::<ICoreWebView2_2>() else {
        hand_over(String::new());
        return;
    };
    let Ok(manager) = (unsafe { webview2_2.CookieManager() }) else {
        hand_over(String::new());
        return;
    };

    let handler = GetCookiesCompletedHandler::create(Box::new(move |result, list| {
        if result.is_err() {
            hand_over(String::new());
            return Ok(());
        }
        let Some(list) = list else {
            hand_over(String::new());
            return Ok(());
        };
        let mut count = 0u32;
        let _ = unsafe { list.Count(&mut count) };
        let mut pairs: Vec<String> = Vec::with_capacity(count as usize);
        for i in 0..count {
            let Ok(cookie) = (unsafe { list.GetValueAtIndex(i) }) else {
                continue;
            };
            let read = |get: &dyn Fn(&mut PWSTR) -> windows::core::Result<()>| {
                let mut raw = PWSTR::null();
                match get(&mut raw) {
                    Ok(()) => take_pwstr(raw),
                    Err(_) => String::new(),
                }
            };
            let name = read(&|out| unsafe { cookie.Name(out) });
            if name.is_empty() {
                continue;
            }
            let value = read(&|out| unsafe { cookie.Value(out) });
            pairs.push(format!("{name}={value}"));
        }
        hand_over(pairs.join("; "));
        Ok(())
    }));

    let wide: Vec<u16> = url.encode_utf16().chain(std::iter::once(0)).collect();
    if unsafe { manager.GetCookies(windows::core::PCWSTR(wide.as_ptr()), &handler) }.is_err() {
        log::debug!("could not read cookies for a download; continuing without them");
    }
}

/// The folder a download is written to: `Settings::download_dir` when it is
/// set *and still exists*, otherwise the OS "Downloads" folder.
///
/// The existence check is the point — a configured folder can be renamed,
/// unplugged (external drive) or deleted long after it was chosen, and
/// without this the download would fail at the final rename with the file
/// already fetched.
pub fn resolve_download_dir(app: &AppHandle, configured: &str) -> std::path::PathBuf {
    let configured = configured.trim();
    if !configured.is_empty() {
        let path = std::path::PathBuf::from(configured);
        if path.is_dir() {
            return path;
        }
        log::warn!("configured download folder is unavailable, using the system one: {configured}");
    }
    app.path()
        .download_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
}

/// Records the download and hands the transfer to `DownloadManager`. Shared
/// by both paths above (straight to the configured folder, or to whatever
/// the save dialog returned).
fn begin(
    app: &AppHandle,
    url: String,
    target: std::path::PathBuf,
    fallback_name: String,
    incognito: bool,
    cookie_header: String,
    referer: Option<String>,
    tab_id: Option<String>,
) {
    let filename = target
        .file_name()
        .map(|f| f.to_string_lossy().to_string())
        .unwrap_or(fallback_name);
    let path_string = target.to_string_lossy().to_string();

    let id = app
        .state::<DownloadsState>()
        .start(url.clone(), filename, path_string, incognito);
    let _ = app.emit("downloads-changed", ());

    let manager = app.state::<DownloadManager>();
    manager.set_context(&id, None, tab_id);
    manager.start(app.clone(), id, url, target, cookie_header, referer);
}

/// The `Referer` a browser would send for a request to `target` made from
/// the page at `page`, under the default policy every engine uses
/// (`strict-origin-when-cross-origin`): the whole address, less its fragment
/// and any user:password, for the same origin; only the origin for another
/// one; nothing at all from HTTPS to plain HTTP, or from a page that is not
/// a website (the browser's own pages, `about:blank`).
///
/// WebView2's own download sent this; the `reqwest` transfer that replaced it
/// sent none, and hosts that refuse hotlinking answered with a 403 — the
/// download failed where any other browser fetched the file.
fn referer_for(page: &str, target: &str) -> Option<String> {
    let page = tauri::Url::parse(page).ok()?;
    let target = tauri::Url::parse(target).ok()?;
    let host = page.host_str()?;
    if !matches!(page.scheme(), "http" | "https") || crate::url_policy::is_app_host(host) {
        return None;
    }
    if page.scheme() == "https" && target.scheme() != "https" {
        return None;
    }
    if page.origin() == target.origin() {
        let mut full = page;
        full.set_fragment(None);
        let _ = full.set_username("");
        let _ = full.set_password(None);
        return Some(full.to_string());
    }
    Some(format!("{}/", page.origin().ascii_serialization()))
}

#[cfg(test)]
mod tests {
    use super::referer_for;

    #[test]
    fn same_origin_sends_the_page_without_fragment_or_credentials() {
        assert_eq!(
            referer_for("https://u:p@a.example/dir/page?x=1#top", "https://a.example/f.zip").as_deref(),
            Some("https://a.example/dir/page?x=1")
        );
    }

    #[test]
    fn another_origin_gets_only_the_origin() {
        assert_eq!(
            referer_for("https://a.example/dir/page?x=1", "https://cdn.example/f.zip").as_deref(),
            Some("https://a.example/")
        );
    }

    #[test]
    fn nothing_on_a_downgrade_or_from_a_non_web_page() {
        assert_eq!(referer_for("https://a.example/", "http://a.example/f.zip"), None);
        assert_eq!(referer_for("about:blank", "https://a.example/f.zip"), None);
        assert_eq!(referer_for("http://tauri.localhost/newtab.html", "https://a.example/f"), None);
    }
}
