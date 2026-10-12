use std::collections::HashMap;

use tauri::{AppHandle, Emitter, Manager};

use crate::permissions::storage::{PermissionKind, PermissionValue, PermissionsState};
use crate::state::browser_state::BrowserState;
use crate::state::tab_state::tab_webview_label;

#[tauri::command]
pub fn get_permission(app: AppHandle, origin: String, kind: PermissionKind) -> PermissionValue {
    app.state::<PermissionsState>().get(&origin, kind)
}

#[tauri::command]
pub fn set_permission(
    app: AppHandle,
    origin: String,
    kind: PermissionKind,
    value: PermissionValue,
) {
    app.state::<PermissionsState>()
        .set(origin.clone(), kind, value);
    push_permission_to_webview2(&app, kind, origin, value);
    let _ = app.emit("permissions-changed", ());
}

/// Pushes a just-changed decision into WebView2's own profile-level
/// permission cache (see `permissions::native::push_permission_state`'s doc
/// comment for why writing `PermissionsState` alone isn't enough) — routed
/// through whichever tab happens to be active, same as `clear_site_data`
/// below, since this is a profile-wide API rather than a per-webview one.
fn push_permission_to_webview2(
    app: &AppHandle,
    kind: PermissionKind,
    origin: String,
    value: PermissionValue,
) {
    let active_id = app.state::<BrowserState>().any_ordinary_active_tab();
    let Some(active_id) = active_id else {
        return;
    };
    let Some(webview) = app.get_webview(&tab_webview_label(&active_id)) else {
        return;
    };

    #[cfg(windows)]
    {
        let _ = webview.with_webview(move |platform_webview| {
            if let Ok(webview2) = unsafe { platform_webview.controller().CoreWebView2() } {
                crate::permissions::native::push_permission_state(&webview2, kind, &origin, value);
            }
        });
    }
    #[cfg(not(windows))]
    {
        let _ = (webview, kind, origin, value);
    }
}

#[tauri::command]
pub fn list_permissions(
    app: AppHandle,
    origin: String,
) -> HashMap<PermissionKind, PermissionValue> {
    app.state::<PermissionsState>().list_for_origin(&origin)
}

/// Every origin with at least one saved decision — backs the Site
/// Permissions overview page (browser://permissions).
#[tauri::command]
pub fn list_all_permissions(
    app: AppHandle,
) -> Vec<(String, HashMap<PermissionKind, PermissionValue>)> {
    app.state::<PermissionsState>().list_all()
}

#[tauri::command]
pub fn remove_permission(app: AppHandle, origin: String, kind: PermissionKind) {
    app.state::<PermissionsState>().remove(&origin, kind);
    push_permission_to_webview2(&app, kind, origin, PermissionValue::Ask);
    let _ = app.emit("permissions-changed", ());
}

#[tauri::command]
pub fn remove_all_permissions_for_origin(app: AppHandle, origin: String) {
    app.state::<PermissionsState>().remove_origin(&origin);
    for kind in [
        PermissionKind::Camera,
        PermissionKind::Microphone,
        PermissionKind::Geolocation,
        PermissionKind::Notifications,
    ] {
        push_permission_to_webview2(&app, kind, origin.clone(), PermissionValue::Ask);
    }
    let _ = app.emit("permissions-changed", ());
}

/// Resolves a permission request left pending by `permissions::native::install`
/// (see `PendingPermission`'s doc comment for why this reconstructs the COM
/// objects from raw pointers on the main thread instead of touching them
/// directly here).
#[tauri::command]
pub fn respond_to_permission(
    app: AppHandle,
    request_id: String,
    allow: bool,
    remember: bool,
) -> Result<(), String> {
    let pending = app
        .state::<BrowserState>()
        .pending_permissions
        .lock()
        .remove(&request_id);
    let Some(pending) = pending else {
        return Ok(());
    };

    // Never from a private tab, whatever the prompt's checkbox says (it is
    // ticked by default): that would write the private site to disk and make
    // the answer apply in ordinary tabs too.
    if remember && !pending.incognito {
        let value = if allow {
            PermissionValue::Allow
        } else {
            PermissionValue::Deny
        };
        app.state::<PermissionsState>()
            .set(pending.origin.clone(), pending.kind, value);
        push_permission_to_webview2(&app, pending.kind, pending.origin.clone(), value);
        let _ = app.emit("permissions-changed", ());
    }

    crate::permissions::native::resolve_pending(&app, vec![pending], allow);

    Ok(())
}

/// Deletes every stored cookie for `origin` — the explicit "Clear cookies
/// for this site" button in SitePermissionsPanel.tsx. Routed through
/// whichever webview is currently active (cookies are shared across the
/// whole profile, so it doesn't have to be a webview actually showing
/// `origin` — it just needs to be *some* real `ICoreWebView2` to reach the
/// shared `ICoreWebView2CookieManager` through).
#[tauri::command]
pub fn clear_site_data(app: AppHandle, origin: String) -> Result<(), String> {
    let active_id = app.state::<BrowserState>().any_active_tab();
    let Some(active_id) = active_id else {
        return Ok(());
    };
    let webview = app
        .get_webview(&tab_webview_label(&active_id))
        .ok_or("no active webview")?;

    #[cfg(windows)]
    {
        webview
            .with_webview(move |platform_webview| {
                if let Ok(webview2) = unsafe { platform_webview.controller().CoreWebView2() } {
                    crate::permissions::native::clear_cookies_for_origin(&webview2, &origin);
                }
            })
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(windows))]
    {
        let _ = (webview, origin);
    }

    Ok(())
}
