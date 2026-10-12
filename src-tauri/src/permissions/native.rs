use std::sync::atomic::{AtomicU64, Ordering};

use tauri::{AppHandle, Manager};
use webview2_com::take_pwstr;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, ICoreWebView2Profile4, ICoreWebView2_13, ICoreWebView2_2,
    COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_CAMERA,
    COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION, COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
    COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS, COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION,
    COREWEBVIEW2_PERMISSION_STATE_ALLOW, COREWEBVIEW2_PERMISSION_STATE_DEFAULT,
    COREWEBVIEW2_PERMISSION_STATE_DENY,
};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Deferral, ICoreWebView2PermissionRequestedEventArgs,
};
use webview2_com::{PermissionRequestedEventHandler, SetPermissionStateCompletedHandler};
use windows::core::{Interface, HSTRING, PWSTR};

use super::storage::{PermissionKind, PermissionValue, PermissionsState};
use crate::state::browser_state::{BrowserState, PendingPermission};

static NEXT_REQUEST_ID: AtomicU64 = AtomicU64::new(1);

fn map_kind(raw: COREWEBVIEW2_PERMISSION_KIND) -> Option<PermissionKind> {
    match raw {
        COREWEBVIEW2_PERMISSION_KIND_CAMERA => Some(PermissionKind::Camera),
        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE => Some(PermissionKind::Microphone),
        COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION => Some(PermissionKind::Geolocation),
        COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS => Some(PermissionKind::Notifications),
        _ => None,
    }
}

/// `scheme://host[:port]` — a real origin, including the port.
///
/// The port is part of the origin everywhere else that matters: the browser
/// itself treats `https://site.test` and `https://site.test:8443` as separate
/// security principals, and the chrome UI builds its own origin strings from
/// `URL.host` (`AddressBar.tsx`'s `originOf`), which includes a non-default
/// port. Dropping it here meant a decision the user made for one of those was
/// silently applied to the other — and, because the two sides disagreed about
/// the key, a decision saved from the UI for a non-default-port site was
/// never found again by this handler, so the site kept being re-prompted.
/// `Url` normalises away default ports (443 for https, 80 for http), so the
/// common case still reads exactly as before.
fn origin_of(uri: &str) -> Option<String> {
    let parsed = tauri::Url::parse(uri).ok()?;
    let host = parsed.host_str()?;
    Some(match parsed.port() {
        Some(port) => format!("{}://{}:{}", parsed.scheme(), host, port),
        None => format!("{}://{}", parsed.scheme(), host),
    })
}

/// Installs WebView2's `PermissionRequested` handler on a tab's
/// `ICoreWebView2` (called once per tab from `commands::tabs::create_tab`,
/// alongside the other native installs already done there). Only camera,
/// microphone, geolocation and notifications map to a real WebView2
/// permission kind — everything else is left at WebView2's own default
/// handling (`SetState` is simply never called for it).
///
/// For a stored `Allow`/`Deny`, resolves the request synchronously. For
/// `Ask` (including every request while `incognito`, which never consults
/// or writes to `PermissionsState` — matching how incognito never touches
/// history/bookmarks either), takes a `GetDeferral` and forwards the
/// request to the chrome UI via a `permission-requested` event; the deferral
/// and args are kept alive (as raw COM pointers — see the struct doc on
/// `PendingPermission` for why) until `commands::permissions::respond_to_permission`
/// resolves them.
pub fn install(webview2: &ICoreWebView2, app: AppHandle, incognito: bool, tab_id: String) {
    let handler = PermissionRequestedEventHandler::create(Box::new(move |_sender, args| {
        let Some(args) = args else { return Ok(()) };

        let mut kind_raw = COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION;
        let _ = unsafe { args.PermissionKind(&mut kind_raw) };
        let Some(kind) = map_kind(kind_raw) else {
            return Ok(());
        };

        let mut uri_pwstr = PWSTR::null();
        let _ = unsafe { args.Uri(&mut uri_pwstr) };
        let uri_string = take_pwstr(uri_pwstr);
        let Some(origin) = origin_of(&uri_string) else {
            return Ok(());
        };

        let value = if incognito {
            PermissionValue::Ask
        } else {
            app.state::<PermissionsState>().get(&origin, kind)
        };

        match value {
            PermissionValue::Allow => {
                let _ = unsafe { args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW) };
            }
            PermissionValue::Deny => {
                let _ = unsafe { args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY) };
            }
            PermissionValue::Ask => {
                let Ok(deferral) = (unsafe { args.GetDeferral() }) else {
                    return Ok(());
                };
                let request_id = NEXT_REQUEST_ID.fetch_add(1, Ordering::Relaxed).to_string();

                let args_raw = args.into_raw() as isize;
                let deferral_raw = deferral.into_raw() as isize;
                app.state::<BrowserState>()
                    .pending_permissions
                    .lock()
                    .insert(
                        request_id.clone(),
                        PendingPermission {
                            args_raw,
                            deferral_raw,
                            origin: origin.clone(),
                            kind,
                            tab_id: tab_id.clone(),
                            incognito,
                            requested_at: std::time::Instant::now(),
                        },
                    );

                crate::browser_window::emit_to_tab_window(
                    &app,
                    &tab_id,
                    "permission-requested",
                    serde_json::json!({ "requestId": request_id, "origin": origin, "kind": kind }),
                );
            }
        }

        Ok(())
    }));

    let mut token = 0i64;
    let _ = unsafe { webview2.add_PermissionRequested(&handler, &mut token) };
}

/// Pushes a stored decision into WebView2's own profile-level permission
/// store — not just `PermissionsState` (our JSON file). `install`'s
/// `PermissionRequested` handler above only fires for a *new* request;
/// WebView2 caches its own resolved decision per (profile, origin, kind)
/// for as long as the profile lives, the same way Chrome does. Without this,
/// changing a stored decision (via `commands::permissions::set_permission`,
/// `remove_permission`, or answering a live prompt with `remember: true`)
/// left any tab that had already resolved that origin+kind completely
/// unaffected — a page mid-`getUserMedia()` call, or one that simply
/// already got its one-time Allow/Deny this session, kept whatever it had.
/// `SetPermissionState` is the WebView2 API for setting a permission
/// proactively rather than reactively, and — unlike our own cached
/// `PermissionRequested` response — actually invalidates WebView2's own
/// cache for that origin+kind.
///
/// Routed through whichever webview is handed in — this is a profile-wide
/// API, not a per-webview one, so any live `ICoreWebView2` in the same
/// profile reaches the same store (see `clear_site_data`'s doc comment for
/// the same reasoning applied to cookies).
pub fn push_permission_state(
    webview2: &ICoreWebView2,
    kind: PermissionKind,
    origin: &str,
    value: PermissionValue,
) {
    let Some(webview2_kind) = (match kind {
        PermissionKind::Camera => Some(COREWEBVIEW2_PERMISSION_KIND_CAMERA),
        PermissionKind::Microphone => Some(COREWEBVIEW2_PERMISSION_KIND_MICROPHONE),
        PermissionKind::Geolocation => Some(COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION),
        PermissionKind::Notifications => Some(COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS),
        // Neither of these is a WebView2 permission kind: cookies are
        // enforced by clearing them for the origin, autoplay in the page by
        // `crate::autoplay`'s script. There is no native state to push.
        PermissionKind::Cookies | PermissionKind::Autoplay => None,
    }) else {
        return;
    };
    let state = match value {
        PermissionValue::Allow => COREWEBVIEW2_PERMISSION_STATE_ALLOW,
        PermissionValue::Deny => COREWEBVIEW2_PERMISSION_STATE_DENY,
        PermissionValue::Ask => COREWEBVIEW2_PERMISSION_STATE_DEFAULT,
    };
    let Ok(webview2_13) = webview2.cast::<ICoreWebView2_13>() else {
        return;
    };
    let Ok(profile) = (unsafe { webview2_13.Profile() }) else {
        return;
    };
    let Ok(profile4) = profile.cast::<ICoreWebView2Profile4>() else {
        return;
    };
    let handler = SetPermissionStateCompletedHandler::create(Box::new(|_result| Ok(())));
    let _ = unsafe {
        profile4.SetPermissionState(webview2_kind, &HSTRING::from(origin), state, &handler)
    };
}

/// How long an unanswered permission prompt is kept before being treated as
/// abandoned and denied. Generous — this is a backstop against leaking the
/// COM references forever, not a UX timer.
pub const PENDING_PERMISSION_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(180);

/// Resolves a batch of pending requests that will never be answered by the
/// user, releasing their COM references.
///
/// Both raw pointers are reconstructed with `from_raw`, which takes
/// ownership back — so completing the deferral and then dropping the
/// wrappers releases the underlying COM objects. Skipping this (the old
/// behaviour for any request the user never answered) leaked both objects
/// *and* left WebView2's deferral outstanding, which keeps the originating
/// request blocked inside the engine.
///
/// Abandoned requests are denied rather than allowed, matching how every
/// browser treats a dismissed permission prompt, and nothing is written to
/// `PermissionsState` — a request the user never answered must not turn
/// into a persisted decision.
pub fn release_pending(app: &AppHandle, pending: Vec<PendingPermission>) {
    resolve_pending(app, pending, false)
}

/// Shared resolution path for both the answered case
/// (`respond_to_permission`) and every abandoned case above — one place
/// that reconstructs the raw pointers, so the "reconstructed exactly once,
/// on the main thread" invariant lives in a single function instead of
/// being restated at each call site.
pub fn resolve_pending(app: &AppHandle, pending: Vec<PendingPermission>, allow: bool) {
    if pending.is_empty() {
        return;
    }
    #[cfg(windows)]
    {
        let _ = app.run_on_main_thread(move || {
            for p in pending {
                unsafe {
                    let args = ICoreWebView2PermissionRequestedEventArgs::from_raw(
                        p.args_raw as *mut std::ffi::c_void,
                    );
                    let deferral =
                        ICoreWebView2Deferral::from_raw(p.deferral_raw as *mut std::ffi::c_void);
                    let _ = args.SetState(if allow {
                        COREWEBVIEW2_PERMISSION_STATE_ALLOW
                    } else {
                        COREWEBVIEW2_PERMISSION_STATE_DENY
                    });
                    let _ = deferral.Complete();
                }
            }
        });
    }
    #[cfg(not(windows))]
    {
        let _ = (app, pending);
    }
}

/// Releases every pending request raised by `tab_id` — called from
/// `close_tab`, since the prompt UI goes away with the tab and no answer
/// can ever arrive for it afterwards.
pub fn release_pending_for_tab(app: &AppHandle, tab_id: &str) {
    let drained: Vec<PendingPermission> = {
        let state = app.state::<BrowserState>();
        let mut map = state.pending_permissions.lock();
        let ids: Vec<String> = map
            .iter()
            .filter(|(_, p)| p.tab_id == tab_id)
            .map(|(id, _)| id.clone())
            .collect();
        ids.iter().filter_map(|id| map.remove(id)).collect()
    };
    release_pending(app, drained);
}

/// Releases requests older than `PENDING_PERMISSION_TIMEOUT` — the
/// "user ignored the prompt" case. Driven by the existing periodic sweep in
/// `lib.rs` rather than a timer per request.
pub fn release_expired_pending(app: &AppHandle) {
    let drained: Vec<PendingPermission> = {
        let state = app.state::<BrowserState>();
        let mut map = state.pending_permissions.lock();
        let expired: Vec<String> = map
            .iter()
            .filter(|(_, p)| p.requested_at.elapsed() >= PENDING_PERMISSION_TIMEOUT)
            .map(|(id, _)| id.clone())
            .collect();
        expired.iter().filter_map(|id| map.remove(id)).collect()
    };
    release_pending(app, drained);
}

/// Releases everything still pending — called on window close so shutdown
/// doesn't strand outstanding deferrals inside WebView2.
pub fn release_all_pending(app: &AppHandle) {
    let drained: Vec<PendingPermission> = {
        let state = app.state::<BrowserState>();
        let mut map = state.pending_permissions.lock();
        map.drain().map(|(_, p)| p).collect()
    };
    release_pending(app, drained);
}

/// Deletes every cookie WebView2 currently has stored for `origin` — the
/// explicit "Clear cookies for this site" action in SitePermissionsPanel.tsx
/// (as opposed to `apply_cookie_policy` below, which is the automatic
/// per-load enforcement of a stored "Deny" policy). Cookies are the only
/// piece of "site data" WebView2 exposes a per-origin API for — cache/local
/// storage can only be cleared browser-wide via `ClearBrowsingData`, not
/// scoped to one site, so this deliberately doesn't claim to do more than it
/// does.
pub fn clear_cookies_for_origin(webview2: &ICoreWebView2, origin: &str) {
    let Ok(webview2_2) = webview2.cast::<ICoreWebView2_2>() else {
        return;
    };
    if let Ok(manager) = unsafe { webview2_2.CookieManager() } {
        let _ = unsafe {
            manager.DeleteCookies(
                windows::core::PCWSTR::null(),
                &windows::core::HSTRING::from(origin),
            )
        };
    }
}

/// Cookies aren't a WebView2 `PermissionRequested` kind, so "Deny" is
/// approximated by clearing the origin's cookies on every page load instead
/// of intercepting a request — not a perfect block (a page could still set
/// and briefly use a cookie mid-visit), but a real, working restriction
/// rather than a UI toggle with no effect. Called from `create_tab`'s
/// `PageLoadEvent::Finished` handler.
pub fn apply_cookie_policy(
    webview2: &ICoreWebView2,
    app: &AppHandle,
    loaded_url: &str,
    incognito: bool,
) {
    if incognito {
        return;
    }
    let Some(origin) = origin_of(loaded_url) else {
        return;
    };
    if app
        .state::<PermissionsState>()
        .get(&origin, PermissionKind::Cookies)
        != PermissionValue::Deny
    {
        return;
    }
    let Ok(webview2_2) = webview2.cast::<ICoreWebView2_2>() else {
        return;
    };
    if let Ok(manager) = unsafe { webview2_2.CookieManager() } {
        let _ = unsafe {
            manager.DeleteCookies(
                windows::core::PCWSTR::null(),
                &windows::core::HSTRING::from(loaded_url),
            )
        };
    }
}
