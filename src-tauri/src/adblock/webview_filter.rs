use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tauri::webview::PlatformWebview;
use tauri::{AppHandle, Emitter, Manager};
use webview2_com::take_pwstr;
use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2,
    ICoreWebView2WebResourceRequestedEventArgs, ICoreWebView2WebResourceResponseReceivedEventArgs,
    ICoreWebView2_2, ICoreWebView2_22, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
    COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FETCH,
    COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FONT, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_IMAGE,
    COREWEBVIEW2_WEB_RESOURCE_CONTEXT_MEDIA, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_SCRIPT,
    COREWEBVIEW2_WEB_RESOURCE_CONTEXT_STYLESHEET, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_WEBSOCKET,
    COREWEBVIEW2_WEB_RESOURCE_CONTEXT_XML_HTTP_REQUEST,
    COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
};
use webview2_com::{WebResourceRequestedEventHandler, WebResourceResponseReceivedEventHandler};
use windows::core::{Interface, HSTRING};
use windows::Win32::UI::Shell::SHCreateMemStream;

/// Diagnostic: with `DRIFT_NO_HEADER_REWRITE` in the environment the request
/// handler leaves every request header alone (it still blocks and counts), to
/// tell what the rewriting does to the order the headers go out in.
fn header_rewrite_disabled() -> bool {
    static DISABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *DISABLED.get_or_init(|| std::env::var_os("DRIFT_NO_HEADER_REWRITE").is_some())
}

use crate::security::{warning_page, ThreatList};
use crate::settings::storage::SettingsState;
use crate::state::browser_state::BrowserState;
use crate::suspension::tab_id_from_label;

use super::cname::CnameResolver;
use super::engine::{AdblockEngine, RequestVerdict};

/// Replaces the tab's document-start cosmetic script with `script`.
///
/// `Page.addScriptToEvaluateOnNewDocument` is persistent — it applies to
/// *every* subsequent document in the tab, not just the next one. Left
/// unmanaged that would carry one site's cosmetic rules onto the next site
/// the user visits, hiding elements on a page no rule targeted. So the
/// previous registration is removed first, and its identifier is remembered
/// for the navigation after this one.
fn install_document_start_script(
    webview2: &SendableWebView2,
    slot: &Arc<Mutex<Option<String>>>,
    script: String,
) {
    if let Some(previous) = slot.lock().take() {
        let params = serde_json::json!({ "identifier": previous }).to_string();
        call_cdp(
            webview2.get(),
            "Page.removeScriptToEvaluateOnNewDocument",
            &params,
            |_| {},
        );
    }
    if script.is_empty() {
        return;
    }

    let params = serde_json::json!({ "source": script }).to_string();
    let slot = slot.clone();
    call_cdp(
        webview2.get(),
        "Page.addScriptToEvaluateOnNewDocument",
        &params,
        move |response| {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&response) {
                if let Some(id) = value.get("identifier").and_then(|v| v.as_str()) {
                    *slot.lock() = Some(id.to_string());
                }
            }
        },
    );
}

/// Fires one DevTools Protocol method, handing the JSON response to `on_done`.
fn call_cdp<F>(webview2: &ICoreWebView2, method: &str, params: &str, on_done: F)
where
    F: FnOnce(String) + Send + 'static,
{
    let mut on_done = Some(on_done);
    let completed =
        CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |_result, response| {
            if let Some(on_done) = on_done.take() {
                on_done(response);
            }
            Ok(())
        }));
    let _ = unsafe {
        webview2.CallDevToolsProtocolMethod(
            &HSTRING::from(method),
            &HSTRING::from(params),
            &completed,
        )
    };
}

/// Rewrites `url`'s host to its canonical (CNAME) name, when one is known.
///
/// Returns `None` when the host is not cloaked, when nothing is cached for it
/// yet, or when the rewrite would be a no-op — so the caller can skip the
/// second match attempt entirely in the overwhelmingly common case.
fn uncloaked_url(resolver: &CnameResolver, url: &str) -> Option<String> {
    let mut parsed = tauri::Url::parse(url).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    let canonical = resolver.lookup(&host)?;
    if canonical == host {
        return None;
    }
    parsed.set_host(Some(&canonical)).ok()?;
    Some(parsed.to_string())
}

/// Minimum gap between `adblock-count-changed` emits — see the filter
/// handler below. Blocking is per-request; the UI counter is not.
const COUNTER_EMIT_INTERVAL: Duration = Duration::from_millis(500);

/// How often the YouTube skip-ad poller re-checks the page while its tab is
/// the foreground/active one, once it has established the tab is actually
/// on YouTube.
const SKIP_POLL_INTERVAL: Duration = Duration::from_millis(250);

/// Same, but for a YouTube tab sitting in the background. A backgrounded tab
/// can't be interacted with anyway (no cursor to move, no ad the user is
/// staring at waiting to be skipped), so there's nothing this eval needs to
/// react to quickly — only mute/fast-forward via `youtube_ads::BLOCK_SCRIPT`
/// still matters there (handled in-page, on its own slower background
/// cadence), and the CDP click this poller exists for can wait. Every open
/// background YouTube tab was otherwise paying the same 4 cross-process
/// evals/sec as the one tab actually being watched.
const SKIP_POLL_BACKGROUND_INTERVAL: Duration = Duration::from_secs(1);

/// How often the poller re-checks a tab that is *not* on YouTube. Nothing
/// to do there, so this only needs to be responsive enough to notice a
/// navigation *to* YouTube — checking the URL is nearly free (no round trip
/// into the page), unlike the eval this gates.
const SKIP_IDLE_INTERVAL: Duration = Duration::from_secs(2);

/// Hosts `youtube_ads::BLOCK_SCRIPT` actually installs
/// `window.__adblockGetSkipCoords` on — must stay in sync with that
/// script's own host check, since evaluating the poll expression anywhere
/// else can only ever return `null`.
fn is_youtube_host(url: &str) -> bool {
    let Ok(parsed) = tauri::Url::parse(url) else {
        return false;
    };
    matches!(
        parsed.host_str(),
        Some(
            "www.youtube.com"
                | "youtube.com"
                | "m.youtube.com"
                | "www.youtube-nocookie.com"
                | "youtube-nocookie.com"
        )
    )
}

fn resource_context_to_request_type(
    context: webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_WEB_RESOURCE_CONTEXT,
) -> &'static str {
    match context {
        c if c == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT => "document",
        c if c == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_STYLESHEET => "stylesheet",
        c if c == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_IMAGE => "image",
        c if c == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_SCRIPT => "script",
        c if c == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_MEDIA => "media",
        c if c == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FONT => "font",
        c if c == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_XML_HTTP_REQUEST => "xhr",
        c if c == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_WEBSOCKET => "websocket",
        c if c == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FETCH => "fetch",
        _ => "other",
    }
}

/// Reads one header off a request/response, returning `None` when it is
/// absent or empty.
fn header(
    headers: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2HttpRequestHeaders,
    name: &str,
) -> Option<String> {
    let mut value = windows::core::PWSTR::null();
    if unsafe { headers.GetHeader(&HSTRING::from(name), &mut value) }.is_err() {
        return None;
    }
    let value = take_pwstr(value);
    (!value.is_empty()).then_some(value)
}

/// The document that actually initiated this request, and whether it is an
/// iframe navigation.
///
/// This used to be `webview.url()` unconditionally, which is wrong twice
/// over. During a top-level navigation that returns the URL of the page being
/// navigated *away from*, so every early request on the new page was
/// classified first/third-party against the previous site. And for a request
/// made from inside an iframe it returns the top-level page rather than the
/// frame, so a third-party frame's own first-party requests looked
/// third-party. Since `$third-party` is one of the most common modifiers in
/// every list, both errors corrupt matching across the board.
///
/// `Sec-Fetch-Site`/`Origin`/`Referer` are set by the engine itself on the
/// request being inspected, so they describe the real initiator. `Referer`
/// is preferred over `Origin` because it carries the full URL (the engine's
/// domain matching only needs the host, but a bare origin loses the path that
/// `$matches-path`-style cosmetic scoping wants later).
fn request_origin(
    request: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2WebResourceRequest,
    context: webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_WEB_RESOURCE_CONTEXT,
    url: &str,
    tab_url: &str,
) -> (String, bool) {
    let headers = unsafe { request.Headers() }.ok();
    let dest = headers
        .as_ref()
        .and_then(|h| header(h, "Sec-Fetch-Dest"))
        .unwrap_or_default();
    let is_subdocument = context == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT
        && matches!(dest.as_str(), "iframe" | "frame" | "embed" | "object");

    let initiator = headers
        .as_ref()
        .and_then(|h| header(h, "Referer"))
        .or_else(|| headers.as_ref().and_then(|h| header(h, "Origin")))
        .filter(|v| v != "null");

    // A top-level page is its own context, whoever linked to it. Taking the
    // Referer here made a site opened from a Google result "third-party to
    // google.com", so any `$third-party` rule naming the site blocked the
    // site itself — it opened when typed, and failed with "Page not loaded"
    // when clicked in search results. uBlock Origin matches a main-frame
    // request against its own URL for the same reason.
    let top_level = context == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT && !is_subdocument;
    let source = match initiator {
        _ if top_level => url.to_string(),
        Some(initiator) => initiator,
        None => tab_url.to_string(),
    };
    (source, is_subdocument)
}

/// Everything the request handler needs out of `Settings`, read under a
/// single lock.
///
/// The handler used to take the settings lock up to five separate times per
/// request — once each for HTTPS-only, the per-site user agent, turbo mode,
/// cookie/referrer stripping, and the ad-block allowlist. That runs on
/// WebView2's UI thread for every subresource on the page, so the lock
/// traffic (not the actual filter matching, which is microseconds) was the
/// dominant per-request cost and a direct source of UI stalls on ad-heavy
/// pages.
struct RequestSettings {
    https_only: bool,
    https_only_allowlist: Vec<String>,
    turbo_mode: bool,
    block_third_party_cookies: bool,
    referrer_protection_enabled: bool,
    referrer_protection_allowlist: Vec<String>,
    phishing_protection_enabled: bool,
    warn_lookalike_domains: bool,
    send_gpc: bool,
    send_dnt: bool,
    adblock_enabled: bool,
    adblock_allowlist: Vec<String>,
    site_user_agents: HashMap<String, String>,
}

impl RequestSettings {
    fn read(app: &AppHandle) -> Self {
        let state = app.state::<SettingsState>();
        let settings = state.settings.lock();
        Self {
            https_only: settings.https_only_mode,
            https_only_allowlist: settings.https_only_allowlist.clone(),
            turbo_mode: settings.turbo_mode,
            block_third_party_cookies: settings.block_third_party_cookies,
            referrer_protection_enabled: settings.referrer_protection_enabled,
            referrer_protection_allowlist: settings.referrer_protection_allowlist.clone(),
            phishing_protection_enabled: settings.phishing_protection_enabled,
            warn_lookalike_domains: settings.warn_lookalike_domains,
            send_gpc: settings.send_gpc,
            send_dnt: settings.send_dnt,
            adblock_enabled: settings.adblock_enabled,
            adblock_allowlist: settings.adblock_allowlist.clone(),
            site_user_agents: settings.site_user_agents.clone(),
        }
    }
}

/// The response served in place of a blocked request.
///
/// A bare `403` with no body and no content type (what this used to return)
/// is not inert: an `<img>` or `<script>` that 403s fires `onerror`, and a
/// number of anti-adblock scripts use exactly that signal to detect a
/// blocker. Serving an empty resource of the *expected* type instead makes a
/// blocked request look like an empty one, which is both quieter and closer
/// to what uBlock Origin does.
fn blocked_response(
    environment: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment,
    request_type: &str,
) -> Option<webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2WebResourceResponse> {
    let (body, mime): (&[u8], &str) = match request_type {
        "image" => (
            &[
                0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00, 0x00,
                0x00, 0x00, 0x00, 0x00, 0x00, 0x21, 0xF9, 0x04, 0x01, 0x00, 0x00, 0x00, 0x00, 0x2C,
                0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00,
                0x3B,
            ],
            "image/gif",
        ),
        "script" => (b"", "application/javascript"),
        "stylesheet" => (b"", "text/css"),
        "document" => (b"", "text/html"),
        "xhr" | "fetch" => (b"", "application/json"),
        _ => (b"", "text/plain"),
    };
    let stream = (!body.is_empty())
        .then(|| unsafe { SHCreateMemStream(Some(body)) })
        .flatten();
    // A `crossorigin` script or image from a blocked host would otherwise
    // read as a CORS failure, which is noisy in the console. Not for XHR and
    // fetch: a cross-origin request that *fails* is what a page's ad code
    // expects from a blocked ad server and answers by skipping the ad —
    // players such as baskino's sat at 00:00 once the same request came back
    // as an empty success to wait on.
    let cors = if matches!(request_type, "xhr" | "fetch") {
        ""
    } else {
        "\r\nAccess-Control-Allow-Origin: *"
    };
    let headers = format!("Content-Type: {mime}\r\nContent-Length: {}{cors}", body.len());
    unsafe {
        environment.CreateWebResourceResponse(
            stream.as_ref(),
            200,
            &HSTRING::from("OK"),
            &HSTRING::from(headers),
        )
    }
    .ok()
}

/// Serves a `$redirect=` surrogate: adblock-rust hands back a `data:` URL,
/// which we decode into a real response body.
///
/// This is the single highest-impact correctness feature for *not* breaking
/// sites. A list author writing `||google-analytics.com/analytics.js$redirect=
/// google-analytics_analytics.js` means "give the page a working stub", and a
/// blocker that instead serves nothing turns every `ga(...)` call on the page
/// into a TypeError.
fn redirect_response(
    environment: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment,
    data_url: &str,
) -> Option<webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2WebResourceResponse> {
    let rest = data_url.strip_prefix("data:")?;
    let (meta, payload) = rest.split_once(',')?;
    let mime = meta.split(';').next().unwrap_or("text/plain");
    let body = if meta.contains(";base64") {
        use base64::Engine as _;
        base64::engine::general_purpose::STANDARD
            .decode(payload)
            .ok()?
    } else {
        payload.as_bytes().to_vec()
    };

    let stream = (!body.is_empty())
        .then(|| unsafe { SHCreateMemStream(Some(&body)) })
        .flatten();
    // Without a CORS header a `crossorigin` script/fetch to the blocked host
    // reads as a CORS failure, which is both noisy and a blocker tell.
    let headers = format!(
        "Content-Type: {mime}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *",
        body.len()
    );
    unsafe {
        environment.CreateWebResourceResponse(
            stream.as_ref(),
            200,
            &HSTRING::from("OK"),
            &HSTRING::from(headers),
        )
    }
    .ok()
}

/// Shows the tab's media list what one response was, if it looks like a video
/// or audio stream — see `downloads::media`.
///
/// Called for every response a page receives, so everything is read lazily and
/// in the order that rules most out first: the status, then the content type;
/// only a response that survives both has its request's headers read.
fn note_media_response(
    app: &AppHandle,
    tab_id: &str,
    sender: Option<&ICoreWebView2>,
    args: &ICoreWebView2WebResourceResponseReceivedEventArgs,
) {
    use crate::downloads::media::{classify, MediaSniffer, Observed};

    let (Ok(request), Ok(response)) = (unsafe { args.Request() }, unsafe { args.Response() }) else {
        return;
    };
    let mut status = 0i32;
    if unsafe { response.StatusCode(&mut status) }.is_err() || !(status == 200 || status == 206) {
        return;
    }
    let mut uri = windows::core::PWSTR::null();
    if unsafe { request.Uri(&mut uri) }.is_err() {
        return;
    }
    let url = take_pwstr(uri);
    let Ok(response_headers) = (unsafe { response.Headers() }) else {
        return;
    };
    let read_response = |name: &str| -> Option<String> {
        let mut value = windows::core::PWSTR::null();
        unsafe { response_headers.GetHeader(&HSTRING::from(name), &mut value) }.ok()?;
        Some(take_pwstr(value))
    };
    let content_type = read_response("Content-Type").unwrap_or_default();
    // A 206 reports the whole file's size after the slash of `Content-Range`;
    // its `Content-Length` is only the slice.
    let size = if status == 206 {
        read_response("Content-Range").and_then(|r| r.rsplit('/').next().and_then(|n| n.trim().parse::<i64>().ok()))
    } else {
        read_response("Content-Length").and_then(|n| n.trim().parse::<i64>().ok())
    };
    if classify(&url, status as u16, &content_type, size).is_none() {
        return;
    }

    let (mut referer, mut origin) = (None, None);
    if let Ok(request_headers) = unsafe { request.Headers() } {
        let read_request = |name: &str| -> Option<String> {
            let mut value = windows::core::PWSTR::null();
            unsafe { request_headers.GetHeader(&HSTRING::from(name), &mut value) }.ok()?;
            Some(take_pwstr(value)).filter(|v| !v.is_empty())
        };
        referer = read_request("Referer");
        origin = read_request("Origin");
    }
    let page_url = sender
        .and_then(|webview| {
            let mut source = windows::core::PWSTR::null();
            unsafe { webview.Source(&mut source) }.ok()?;
            Some(take_pwstr(source))
        })
        .unwrap_or_default();

    let sniffer = app.state::<MediaSniffer>();
    let seen = Observed {
        url: &url,
        status: status as u16,
        content_type: &content_type,
        size,
        referer,
        origin,
        page_url: &page_url,
    };
    if sniffer.observe(tab_id, seen).is_some() {
        crate::browser_window::emit_to_tab_window(
            app,
            tab_id,
            "media-sniffed",
            serde_json::json!({ "tabId": tab_id, "count": sniffer.count(tab_id) }),
        );
    }
}

/// Installs a native WebView2 request filter that blocks matching network
/// requests before they're sent, by hooking WebView2's own
/// `WebResourceRequested` COM event directly. This is the same mechanism
/// Chromium-based ad blockers use natively, and avoids routing traffic
/// through a local proxy — an earlier proxy-based approach reliably hung
/// WebView2 startup on this setup.
pub fn install(
    webview: tauri::Webview,
    platform_webview: PlatformWebview,
    engine: Arc<AdblockEngine>,
    cname_resolver: Arc<CnameResolver>,
    threat_list: Arc<ThreatList>,
    app: AppHandle,
) {
    let webview2 = match unsafe { platform_webview.controller().CoreWebView2() } {
        Ok(w) => w,
        Err(err) => {
            log::error!("failed to get ICoreWebView2, ad blocking inactive for this tab: {err}");
            return;
        }
    };

    let filter_registered = match webview2.cast::<ICoreWebView2_22>() {
        Ok(webview2_22) => unsafe {
            webview2_22.AddWebResourceRequestedFilterWithRequestSourceKinds(
                &HSTRING::from("*"),
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
            )
        }
        .map_err(|err| {
            log::warn!(
                "source-kind filter registration failed, falling back to document-only: {err}"
            );
            err
        }),
        Err(err) => {
            log::info!("ICoreWebView2_22 unavailable, worker requests will not be filtered: {err}");
            Err(err)
        }
    };
    if filter_registered.is_err() {
        if let Err(err) = unsafe {
            webview2.AddWebResourceRequestedFilter(
                &HSTRING::from("*"),
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
            )
        } {
            log::error!(
                "failed to add web resource filter, ad blocking inactive for this tab: {err}"
            );
            return;
        }
    }

    let environment = platform_webview.environment();

    call_cdp(&webview2, "Page.enable", "{}", |_| {});
    let webview2_for_cosmetic = SendableWebView2(webview2.clone());
    let cosmetic_script_id: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));

    let last_count_emit: Mutex<Option<Instant>> = Mutex::new(None);
    let webview_for_source = webview.clone();
    let tab_id_for_insight = tab_id_from_label(&webview).ok();
    // What blocks are counted under: the tab, or -- for a site opened "as an
    // app", which has no tab -- the window's own label, so that window can
    // show a count of its own.
    let count_key = tab_id_for_insight
        .clone()
        .unwrap_or_else(|| webview.label().to_string());
    let app_for_poller = app.clone();
    let timing = tab_id_for_insight.as_deref().map(|id| {
        app.state::<crate::state::browser_state::BrowserState>()
            .navigation_timings
            .filter(id)
    });
    let timing_for_response = timing.clone();
    // The response handler below (the request handler takes `app` and the tab
    // id into itself) is what notices the streams a page loads.
    let app_for_media = app.clone();
    let tab_for_media = tab_id_for_insight.clone();
    let handler = WebResourceRequestedEventHandler::create(Box::new(move |_sender, args| {
        let filter_started = std::time::Instant::now();
        let Some(args): Option<ICoreWebView2WebResourceRequestedEventArgs> = args else {
            return Ok(());
        };

        let Ok(request) = (unsafe { args.Request() }) else {
            return Ok(());
        };

        let mut uri_ptr = windows::core::PWSTR::null();
        if unsafe { request.Uri(&mut uri_ptr) }.is_err() {
            return Ok(());
        }
        let url = take_pwstr(uri_ptr);
        if url.is_empty() {
            return Ok(());
        }

        // A download that answers a form (a POST) cannot be fetched again
        // with a GET; the downloads code needs to know which ones those were.
        let mut method_ptr = windows::core::PWSTR::null();
        if unsafe { request.Method(&mut method_ptr) }.is_ok() {
            let method = take_pwstr(method_ptr);
            if !method.eq_ignore_ascii_case("GET") && !method.eq_ignore_ascii_case("HEAD") {
                crate::downloads::native::note_non_get_request(&url);
            }
        }

        let mut resource_context = Default::default();
        let _ = unsafe { args.ResourceContext(&mut resource_context) };
        let mut request_type = resource_context_to_request_type(resource_context);

        let request_host = tauri::Url::parse(&url)
            .ok()
            .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()));

        let settings = RequestSettings::read(&app);

        // A plugin's own page files (`plugins::page`) and the browser's own
        // pages and IPC (`tauri.localhost`, `ipc.localhost`) are answered by
        // this app, not fetched: there is nothing to upgrade, and a redirect to
        // `https://` would break them while HTTPS-only mode is on.
        let own_plugin_page = request_host.as_deref().is_some_and(|host| {
            crate::plugins::page::is_own_host(host) || crate::url_policy::is_app_host(host)
        });
        if let Some(rest) = url.strip_prefix("http://").filter(|_| !own_plugin_page) {
            let allowed = settings.https_only
                && request_host.as_ref().is_some_and(|h| {
                    crate::url_policy::host_matches_list(&settings.https_only_allowlist, h)
                });
            if settings.https_only && !allowed {
                let https_url = format!("https://{rest}");
                if let Ok(response) = unsafe {
                    environment.CreateWebResourceResponse(
                        None,
                        307,
                        &HSTRING::from("Temporary Redirect"),
                        &HSTRING::from(format!("Location: {https_url}")),
                    )
                } {
                    let _ = unsafe { args.SetResponse(&response) };
                }
                return Ok(());
            }
        }

        // The header of a page's first request goes out before the per-webview
        // user agent is applied, so rewrite it here too. Runs before the
        // per-site override below, which replaces the whole string.
        let rewrite_headers = !header_rewrite_disabled();
        if let (true, Ok(headers)) = (crate::user_agent::REBRAND && rewrite_headers, unsafe { request.Headers() }) {
            let key = HSTRING::from("User-Agent");
            let mut value = windows::core::PWSTR::null();
            if unsafe { headers.GetHeader(&key, &mut value) }.is_ok() {
                let value = take_pwstr(value);
                if !value.is_empty() {
                    let rewritten = crate::user_agent::debrand(&value);
                    let _ = unsafe { headers.SetHeader(&key, &HSTRING::from(rewritten)) };
                }
            }
        }

        if let Some(override_ua) = site_user_agent(&settings.site_user_agents, &url) {
            if let Ok(headers) = unsafe { request.Headers() } {
                let _ = unsafe {
                    headers.SetHeader(&HSTRING::from("User-Agent"), &HSTRING::from(override_ua))
                };
            }
        }

        // The opt-out signals (`Settings::send_gpc`, `send_dnt`), on every
        // request the page makes: a site reads them from the one it is
        // answering. The matching `navigator` properties are set by
        // `privacy::page_script`.
        if (settings.send_gpc || settings.send_dnt) && rewrite_headers {
            if let Ok(headers) = unsafe { request.Headers() } {
                if settings.send_gpc {
                    let _ = unsafe { headers.SetHeader(&HSTRING::from("Sec-GPC"), &HSTRING::from("1")) };
                }
                if settings.send_dnt {
                    let _ = unsafe { headers.SetHeader(&HSTRING::from("DNT"), &HSTRING::from("1")) };
                }
            }
        }

        // Only while Drift rebrands the engine (see `user_agent::REBRAND`);
        // otherwise the engine's own client hints go out untouched, matching
        // its user-agent string and what scripts read.
        if let (true, Ok(headers)) = (crate::user_agent::REBRAND && rewrite_headers, unsafe { request.Headers() }) {
            for name in ["Sec-CH-UA", "Sec-CH-UA-Full-Version-List"] {
                let key = HSTRING::from(name);
                let mut value = windows::core::PWSTR::null();
                if unsafe { headers.GetHeader(&key, &mut value) }.is_err() {
                    continue;
                }
                let value = take_pwstr(value);
                if value.is_empty() {
                    continue;
                }
                let rewritten = crate::user_agent::debrand_client_hint(&value);
                let _ = unsafe { headers.SetHeader(&key, &HSTRING::from(rewritten)) };
            }
        }

        if settings.turbo_mode {
            if let Ok(headers) = unsafe { request.Headers() } {
                let _ =
                    unsafe { headers.SetHeader(&HSTRING::from("Save-Data"), &HSTRING::from("on")) };
            }
            if resource_context == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_IMAGE {
                if let Ok(response) = unsafe {
                    environment.CreateWebResourceResponse(
                        None,
                        403,
                        &HSTRING::from("Blocked (Turbo mode)"),
                        &HSTRING::from(""),
                    )
                } {
                    let _ = unsafe { args.SetResponse(&response) };
                }
                return Ok(());
            }
        }

        // Falls back to the request's own URL, not an empty string, when the
        // tab's committed URL can't be read (possible very early in a tab's
        // life, before its first real navigation completes). `request_origin`
        // uses this as `source_url` when there's no Referer/Origin header,
        // and `AdblockEngine::check_request` treats a `source_url` that
        // fails to parse as a reason to skip filtering entirely rather than
        // block — an empty string here silently exempted every such
        // subresource request from ad/tracker blocking. `url` at least
        // always parses (it's the request WebView2 itself is about to make),
        // so this keeps the request inside the normal first/third-party
        // check instead of falling out of it.
        let tab_url = webview_for_source
            .url()
            .map(|u| u.to_string())
            .unwrap_or_else(|_| url.clone());
        let (source_url, is_subdocument) =
            request_origin(&request, resource_context, &url, &tab_url);
        if is_subdocument {
            request_type = "subdocument";
        }

        if resource_context != COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT {
            let doc_host = tauri::Url::parse(&source_url)
                .ok()
                .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()));
            if let (Some(request_host), Some(doc_host)) = (request_host.clone(), doc_host.clone()) {
                if request_host != doc_host
                    && !crate::url_policy::same_site_hosts(&request_host, &doc_host)
                    && !crate::url_policy::is_human_check_host(&request_host)
                {
                    let block_cookies = settings.block_third_party_cookies;
                    let strip_referrer = settings.referrer_protection_enabled
                        && !crate::url_policy::host_matches_list(
                            &settings.referrer_protection_allowlist,
                            &doc_host,
                        );
                    if block_cookies || strip_referrer {
                        if let Ok(headers) = unsafe { request.Headers() } {
                            if block_cookies {
                                let _ = unsafe { headers.RemoveHeader(&HSTRING::from("Cookie")) };
                            }
                            if strip_referrer {
                                if let Ok(doc_url) = tauri::Url::parse(&source_url) {
                                    let origin = match doc_url.port() {
                                        Some(port) => {
                                            format!("{}://{}:{}", doc_url.scheme(), doc_host, port)
                                        }
                                        None => format!("{}://{}", doc_url.scheme(), doc_host),
                                    };
                                    let _ = unsafe {
                                        headers.SetHeader(
                                            &HSTRING::from("Referer"),
                                            &HSTRING::from(origin),
                                        )
                                    };
                                }
                            }
                        }
                    }
                }
            }
        }

        if resource_context == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT {
            // A name that imitates another with letters of a different
            // alphabet: the page is held back with an explanation, and the
            // same "continue anyway" the malware warning has.
            if let Some(host) = request_host.as_ref() {
                if settings.warn_lookalike_domains
                    && !is_subdocument
                    && !threat_list.is_bypassed(host)
                    && crate::privacy::is_lookalike_host(host)
                {
                    if let Some(tab_id) = tab_id_for_insight.as_ref() {
                        app.state::<crate::state::browser_state::BrowserState>()
                            .threat_warnings
                            .lock()
                            .insert(tab_id.clone(), host.clone());
                    }
                    let html = warning_page::render_lookalike(
                        host,
                        &crate::privacy::unicode_host(host),
                        crate::ui_text::russian(&app),
                    );
                    if let Some(stream) = unsafe { SHCreateMemStream(Some(html.as_bytes())) } {
                        if let Ok(response) = unsafe {
                            environment.CreateWebResourceResponse(
                                Some(&stream),
                                200,
                                &HSTRING::from("OK"),
                                &HSTRING::from("Content-Type: text/html; charset=utf-8"),
                            )
                        } {
                            let _ = unsafe { args.SetResponse(&response) };
                        }
                    }
                    return Ok(());
                }
            }
            if let Some(host) = request_host.as_ref() {
                if settings.phishing_protection_enabled
                    && threat_list.is_listed(host)
                    && !threat_list.is_bypassed(host)
                {
                    if let Some(tab_id) = tab_id_for_insight.as_ref() {
                        app.state::<crate::state::browser_state::BrowserState>()
                            .threat_warnings
                            .lock()
                            .insert(tab_id.clone(), host.clone());
                    }
                    let html = warning_page::render(host, crate::ui_text::russian(&app));
                    if let Some(stream) = unsafe { SHCreateMemStream(Some(html.as_bytes())) } {
                        if let Ok(response) = unsafe {
                            environment.CreateWebResourceResponse(
                                Some(&stream),
                                200,
                                &HSTRING::from("OK"),
                                &HSTRING::from("Content-Type: text/html; charset=utf-8"),
                            )
                        } {
                            let _ = unsafe { args.SetResponse(&response) };
                        }
                    }
                    return Ok(());
                }
            }
        }

        let allowlist_target =
            if resource_context == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT && !is_subdocument {
                &url
            } else {
                &source_url
            };
        let adblock_disabled = !settings.adblock_enabled
            || crate::adblock::allowlist::is_url_allowlisted(
                &settings.adblock_allowlist,
                allowlist_target,
            );

        let verdict = if adblock_disabled {
            RequestVerdict::Allow
        } else {
            match engine.check_request(
                &url,
                &source_url,
                request_type,
                "GET",
                Some(count_key.as_str()),
            ) {
                RequestVerdict::Allow => match uncloaked_url(&cname_resolver, &url) {
                    Some(uncloaked) => {
                        let verdict = engine.check_request(
                            &uncloaked,
                            &source_url,
                            request_type,
                            "GET",
                            Some(count_key.as_str()),
                        );
                        if !matches!(verdict, RequestVerdict::Allow) {
                            log::debug!("cname-uncloaked block: {url} -> {uncloaked}");
                        }
                        verdict
                    }
                    None => RequestVerdict::Allow,
                },
                other => other,
            }
        };

        if resource_context == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT && !is_subdocument {
            if let Some(timing) = timing.as_ref() {
                timing.document_started(&url);
            }
            let script = if adblock_disabled {
                crate::adblock::cosmetic::disable_script()
            } else {
                crate::adblock::cosmetic::page_script(
                    &engine.page_resources(&url),
                    engine.csp_directives(&url, &source_url).as_deref(),
                    request_host.as_deref().unwrap_or(""),
                )
            };
            install_document_start_script(&webview2_for_cosmetic, &cosmetic_script_id, script);
        }

        // The page being opened, not something on it. An ad filter's job is
        // the requests a page makes; refusing the page itself left an empty
        // response the browser showed as "Page not loaded" -- a clicked search
        // result that simply failed. Now it either loads (the reader chose to
        // open it this session) or explains itself and offers the way through.
        let verdict = if resource_context == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT
            && !is_subdocument
            && !matches!(verdict, RequestVerdict::Allow)
        {
            let host = request_host.clone().unwrap_or_default();
            let bypassed = app
                .state::<BrowserState>()
                .filter_bypassed_hosts
                .lock()
                .contains(&host);
            if bypassed || host.is_empty() {
                RequestVerdict::Allow
            } else {
                // Keyed by the tab, or by the window's own label for a site
                // opened "as an app", which has no tab -- so its "Open
                // anyway" button works as well.
                let key = tab_id_for_insight
                    .clone()
                    .unwrap_or_else(|| webview_for_source.label().to_string());
                app.state::<BrowserState>()
                    .filter_block_pages
                    .lock()
                    .insert(key, host.clone());
                let html = crate::security::warning_page::render_filter_block(
                    &host,
                    crate::ui_text::russian(&app),
                );
                if let Some(stream) = unsafe { SHCreateMemStream(Some(html.as_bytes())) } {
                    if let Ok(response) = unsafe {
                        environment.CreateWebResourceResponse(
                            Some(&stream),
                            200,
                            &HSTRING::from("OK"),
                            &HSTRING::from("Content-Type: text/html; charset=utf-8"),
                        )
                    } {
                        let _ = unsafe { args.SetResponse(&response) };
                    }
                }
                return Ok(());
            }
        } else {
            verdict
        };

        let blocked = !matches!(verdict, RequestVerdict::Allow);
        if let Some(timing) = timing.as_ref() {
            timing.record(filter_started.elapsed().as_micros() as u64, blocked);
        }
        match &verdict {
            RequestVerdict::Redirect(data_url) => {
                if let Some(response) = redirect_response(&environment, data_url) {
                    let _ = unsafe { args.SetResponse(&response) };
                } else if let Some(response) = blocked_response(&environment, request_type) {
                    let _ = unsafe { args.SetResponse(&response) };
                }
            }
            RequestVerdict::Block => {
                if let Some(response) = blocked_response(&environment, request_type) {
                    let _ = unsafe { args.SetResponse(&response) };
                }
            }
            RequestVerdict::Allow => {}
        }
        if blocked {
            let now = Instant::now();
            let mut last = last_count_emit.lock();
            if last.is_none_or(|t: Instant| now.duration_since(t) >= COUNTER_EMIT_INTERVAL) {
                *last = Some(now);
                drop(last);
                let window = tab_id_for_insight
                    .as_deref()
                    .map(|id| crate::browser_window::of_tab(&app, id))
                    .unwrap_or_else(|| crate::browser_window::MAIN.to_string());
                let _ = app.emit_to(window.as_str(), "adblock-count-changed", serde_json::json!({
                        "id": tab_id_for_insight,
                        "tabCount": tab_id_for_insight
                            .as_deref()
                            .map(|id| engine.tab_blocked_count(id))
                            .unwrap_or(0),
                        "total": engine.blocked_count(),
                    }),
                );
                if tab_id_for_insight.is_none() {
                    crate::site_app::show_blocked_count(
                        &app,
                        &count_key,
                        engine.tab_blocked_count(&count_key),
                    );
                }
            }
        }

        // The developer tools see a blocked request as an ordinary empty
        // response (see `blocked_response`), so while a tab is being
        // inspected each one is reported for its Network pane to mark.
        if blocked {
            if let Some(tab_id) = tab_id_for_insight.as_ref() {
                if app
                    .state::<BrowserState>()
                    .insight_enabled_tabs
                    .lock()
                    .contains(tab_id)
                {
                    crate::browser_window::emit_to_tab_window(
                        &app,
                        tab_id,
                        "devtools-blocked-request",
                        serde_json::json!({ "id": tab_id, "url": url, "requestType": request_type }),
                    );
                }
            }
        }

        Ok(())
    }));

    let mut token = 0i64;
    if let Err(err) = unsafe { webview2.add_WebResourceRequested(&handler, &mut token) } {
        log::error!("failed to register WebResourceRequested handler, ad blocking inactive for this tab: {err}");
    }

    let response_handler =
        WebResourceResponseReceivedEventHandler::create(Box::new(move |sender, args| {
            let Some(args): Option<ICoreWebView2WebResourceResponseReceivedEventArgs> = args else {
                return Ok(());
            };

            if let Some(tab_id) = tab_for_media.as_deref() {
                note_media_response(&app_for_media, tab_id, sender.as_ref(), &args);
            }

            if let Some(timing) = timing_for_response.as_ref() {
                if let Ok(request) = unsafe { args.Request() } {
                    let mut uri_ptr = windows::core::PWSTR::null();
                    if unsafe { request.Uri(&mut uri_ptr) }.is_ok() {
                        timing.response_received(&take_pwstr(uri_ptr));
                    }
                }
            }

            Ok(())
        }));
    let mut response_token = 0i64;
    match webview2.cast::<ICoreWebView2_2>() {
        Ok(webview2_2) => {
            if let Err(err) = unsafe {
                webview2_2.add_WebResourceResponseReceived(&response_handler, &mut response_token)
            } {
                log::error!("failed to register WebResourceResponseReceived handler, Network pane timing/headers inactive for this tab: {err}");
            }
        }
        Err(err) => {
            log::error!("ICoreWebView2_2 unavailable, Network pane timing/headers inactive for this tab: {err}");
        }
    }

    start_skip_button_poller(webview, webview2, app_for_poller);
}

/// YouTube's "Skip Ad" button is a Polymer/Lit component that appears to
/// check `event.isTrusted`, which no amount of synthetic `dispatchEvent`/
/// `.click()` from injected JS can satisfy — that flag is set by the
/// browser's real input pipeline and cannot be forged from script.
/// `window.chrome.webview.postMessage` (the usual native bridge for this)
/// didn't reliably reach our `WebMessageReceived` handler in this embedding,
/// so instead this polls the page from the Rust side via `eval_with_callback`
/// (confirmed to round-trip reliably) for the skip button's coordinates, and
/// replays a genuinely trusted click there using WebView2's DevTools
/// Protocol bridge — the same mechanism Puppeteer/Playwright use to drive
/// real browsers, since it goes through Chromium's actual input pipeline
/// rather than JS event dispatch.
/// `ICoreWebView2` wraps a raw COM pointer and isn't `Send`, but Tauri's
/// `eval_with_callback` (and our own polling loop) require `Send` bounds on
/// the closures they store even though WebView2 always actually invokes them
/// back on the same (main/STA) thread the object was created on. Wrapping it
/// here asserts that real invariant to satisfy the type system; it would be
/// unsound if this were ever touched from a different thread, which it isn't.
struct SendableWebView2(ICoreWebView2);
unsafe impl Send for SendableWebView2 {}

impl SendableWebView2 {
    fn get(&self) -> &ICoreWebView2 {
        &self.0
    }
}

fn start_skip_button_poller(webview: tauri::Webview, webview2: ICoreWebView2, app: AppHandle) {
    let webview2 = SendableWebView2(webview2);
    let last_click: Arc<Mutex<Option<Instant>>> = Arc::new(Mutex::new(None));
    let tab_id = tab_id_from_label(&webview).ok();

    tauri::async_runtime::spawn(async move {
        loop {
            let Ok(url) = webview.url() else {
                return;
            };
            if !is_youtube_host(url.as_str()) {
                tokio::time::sleep(SKIP_IDLE_INTERVAL).await;
                continue;
            }

            let is_active = tab_id.as_deref().is_none_or(|id| {
                app.state::<BrowserState>().is_active_tab(id)
            });
            let poll_interval = if is_active {
                SKIP_POLL_INTERVAL
            } else {
                SKIP_POLL_BACKGROUND_INTERVAL
            };
            tokio::time::sleep(poll_interval).await;

            let recently_clicked = last_click
                .lock()
                .is_some_and(|t| t.elapsed() < Duration::from_millis(1500));
            if recently_clicked {
                continue;
            }

            let webview2 = SendableWebView2(webview2.get().clone());
            let last_click_cb = last_click.clone();
            let journal_app = app.clone();
            let journal_tab = tab_id.clone();
            let query_result = webview.eval_with_callback(
                super::youtube_ads::POLL_EXPRESSION,
                move |result: String| {
                    let Ok(mut value) = serde_json::from_str::<serde_json::Value>(&result) else {
                        return;
                    };
                    if let Some(serde_json::Value::Array(events)) =
                        value.get_mut("d").map(serde_json::Value::take)
                    {
                        super::youtube_ads::record_self_check(
                            &journal_app,
                            journal_tab.clone(),
                            events,
                        );
                    }
                    let coords = value.get("c").cloned().unwrap_or_default();
                    let x = coords.get("x").and_then(|v| v.as_f64());
                    let y = coords.get("y").and_then(|v| v.as_f64());
                    if let (Some(x), Some(y)) = (x, y) {
                        *last_click_cb.lock() = Some(Instant::now());
                        dispatch_trusted_click(webview2.get(), x, y);
                    }
                },
            );
            if query_result.is_err() {
                return;
            }
        }
    });
}

fn dispatch_trusted_click(webview2: &ICoreWebView2, x: f64, y: f64) {
    for phase in ["mousePressed", "mouseReleased"] {
        let params = serde_json::json!({
            "type": phase,
            "x": x,
            "y": y,
            "button": "left",
            "clickCount": 1
        })
        .to_string();
        let completed =
            CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_result, _response| {
                Ok(())
            }));
        let _ = unsafe {
            webview2.CallDevToolsProtocolMethod(
                &HSTRING::from("Input.dispatchMouseEvent"),
                &HSTRING::from(params),
                &completed,
            )
        };
    }
}

/// The user-agent configured for the host of `url`, if any.
///
/// Matched the same way every host rule in the app matches — exact host or any subdomain
/// of it — so one rule covers `example.com` and `docs.example.com`, and
/// cannot leak onto `notexample.com`.
fn site_user_agent(site_user_agents: &HashMap<String, String>, url: &str) -> Option<String> {
    if site_user_agents.is_empty() {
        return None;
    }
    let host = tauri::Url::parse(url)
        .ok()?
        .host_str()?
        .trim_start_matches("www.")
        .to_ascii_lowercase();

    site_user_agents
        .iter()
        .find(|(rule_host, _)| {
            let rule_host = rule_host.trim_start_matches("www.").to_ascii_lowercase();
            !rule_host.is_empty() && (host == rule_host || host.ends_with(&format!(".{rule_host}")))
        })
        .map(|(_, ua)| ua.clone())
}
