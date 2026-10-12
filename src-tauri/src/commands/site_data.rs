//! What sites have stored on this machine, per site.
//!
//! # What this can and cannot see
//!
//! Cookies are the one kind of site data WebView2 lets a host application
//! enumerate: `ICoreWebView2CookieManager::GetCookies` hands back the real
//! list, name and value included, and `DeleteCookies` removes them per
//! origin. Everything else a site stores — localStorage, IndexedDB, Cache
//! Storage, service workers — has no read API at all and no per-origin
//! delete; `ClearBrowsingData` is browser-wide and takes a data-kind, not a
//! host.
//!
//! So this lists cookies and says so, rather than showing a "storage" figure
//! that is really only cookies wearing a bigger name. The one number that
//! *can* be had for the rest is `navigator.storage.estimate()`, which the
//! page itself must answer — see `site_storage_estimate`, which asks a tab
//! that already has the site open and returns nothing when none does.

use std::collections::BTreeMap;

use tauri::{AppHandle, Emitter, Manager};

use crate::state::browser_state::BrowserState;
use crate::state::tab_state::tab_webview_label;

#[cfg(windows)]
use webview2_com::GetCookiesCompletedHandler;
#[cfg(windows)]
use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2, ICoreWebView2_2};
#[cfg(windows)]
use windows::core::Interface;

/// One site's cookies, aggregated. `bytes` is what the cookies themselves
/// occupy as text (name, value, domain and path), which is the figure that
/// matters to a reader asking "what is this site keeping on me" — not
/// whatever the store costs on disk, which WebView2 never says.
#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SiteData {
    /// Cookie domain as stored, leading dot removed (`.example.com` and
    /// `example.com` are one site to anybody reading this list).
    pub host: String,
    pub cookies: usize,
    pub bytes: usize,
    /// Cookies that outlive the session, i.e. ones with an expiry date.
    pub persistent: usize,
}

/// One cookie, for the site that owns it — the "what exactly is in there"
/// half. Values are shown because that is the entire point of looking; they
/// never leave the machine.
#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SiteCookie {
    pub name: String,
    pub value: String,
    pub domain: String,
    pub path: String,
    /// Seconds since the epoch, or null for a session cookie.
    pub expires: Option<f64>,
    pub secure: bool,
    pub http_only: bool,
}

fn normalise_host(domain: &str) -> String {
    domain.trim_start_matches('.').to_ascii_lowercase()
}

/// Whether a cookie filed under `domain` is one `clear_site_cookies` should
/// delete for `host`. Exactly the host for a row of the site-data list, which
/// deletes what that row counted; with `with_parents`, also the cookies the
/// page at `host` is actually sent from its parent domains — a session on
/// `www.youtube.com` lives on `.youtube.com`, and clearing only the exact host
/// from the address bar's panel left the person signed in.
fn cookie_applies(domain: &str, host: &str, with_parents: bool) -> bool {
    domain == host
        || (with_parents && domain.contains('.') && host.ends_with(&format!(".{domain}")))
}

/// Every cookie WebView2 holds for this profile.
///
/// Routed through whichever webview is active, for the same reason
/// `clear_site_data` is: the cookie manager belongs to the profile, not to
/// any one page, and this only needs *some* live `ICoreWebView2` to reach it
/// through. With no tab open there is nothing to ask, and the honest answer
/// is an empty list rather than an error.
#[cfg(windows)]
async fn all_cookies(app: &AppHandle) -> Result<Vec<SiteCookie>, String> {
    let active_id = app.state::<BrowserState>().any_ordinary_active_tab();
    let Some(active_id) = active_id else {
        return Ok(Vec::new());
    };
    let webview = app
        .get_webview(&tab_webview_label(&active_id))
        .ok_or("no active webview")?;

    let (tx, rx) = tokio::sync::oneshot::channel();
    let tx = std::sync::Arc::new(std::sync::Mutex::new(Some(tx)));
    webview
        .with_webview(move |platform_webview| {
            let send = move |value: Result<Vec<SiteCookie>, String>| {
                if let Ok(mut slot) = tx.lock() {
                    if let Some(tx) = slot.take() {
                        let _ = tx.send(value);
                    }
                }
            };
            let Ok(webview2) = (unsafe { platform_webview.controller().CoreWebView2() }) else {
                send(Err("no WebView2 on the active tab".to_string()));
                return;
            };
            request_cookies(&webview2, send);
        })
        .map_err(|e| e.to_string())?;

    rx.await.map_err(|e| e.to_string())?
}

/// The COM half of `all_cookies`: asks for every cookie and hands the
/// flattened list to `send`, which resolves the awaiting command. Bridged
/// with a channel because the completion handler fires on WebView2's own
/// thread — the same shape `commands::print`'s `PrintToPdf` uses.
#[cfg(windows)]
fn request_cookies(
    webview2: &ICoreWebView2,
    send: impl Fn(Result<Vec<SiteCookie>, String>) + 'static,
) {
    let Ok(webview2_2) = webview2.cast::<ICoreWebView2_2>() else {
        send(Err(
            "this WebView2 runtime has no cookie manager".to_string()
        ));
        return;
    };
    let Ok(manager) = (unsafe { webview2_2.CookieManager() }) else {
        send(Err("could not reach the cookie manager".to_string()));
        return;
    };

    let handler = GetCookiesCompletedHandler::create(Box::new(move |result, list| {
        if let Err(e) = result {
            send(Err(e.to_string()));
            return Ok(());
        }
        let Some(list) = list else {
            send(Ok(Vec::new()));
            return Ok(());
        };
        let mut count = 0u32;
        let _ = unsafe { list.Count(&mut count) };
        let mut cookies = Vec::with_capacity(count as usize);
        for i in 0..count {
            let Ok(cookie) = (unsafe { list.GetValueAtIndex(i) }) else {
                continue;
            };
            let read = |get: &dyn Fn(&mut windows::core::PWSTR) -> windows::core::Result<()>| {
                let mut raw = windows::core::PWSTR::null();
                match get(&mut raw) {
                    Ok(()) => webview2_com::take_pwstr(raw),
                    Err(_) => String::new(),
                }
            };
            let name = read(&|out| unsafe { cookie.Name(out) });
            let value = read(&|out| unsafe { cookie.Value(out) });
            let domain = read(&|out| unsafe { cookie.Domain(out) });
            let path = read(&|out| unsafe { cookie.Path(out) });

            let mut is_session = false.into();
            let _ = unsafe { cookie.IsSession(&mut is_session) };
            let mut expires = 0.0f64;
            let _ = unsafe { cookie.Expires(&mut expires) };
            let mut secure = false.into();
            let _ = unsafe { cookie.IsSecure(&mut secure) };
            let mut http_only = false.into();
            let _ = unsafe { cookie.IsHttpOnly(&mut http_only) };

            cookies.push(SiteCookie {
                name,
                value,
                domain,
                path,
                expires: if bool::from(is_session) {
                    None
                } else {
                    Some(expires)
                },
                secure: bool::from(secure),
                http_only: bool::from(http_only),
            });
        }
        send(Ok(cookies));
        Ok(())
    }));

    let _ = unsafe { manager.GetCookies(windows::core::PCWSTR::null(), &handler) };
}

#[cfg(not(windows))]
async fn all_cookies(_app: &AppHandle) -> Result<Vec<SiteCookie>, String> {
    Ok(Vec::new())
}

/// Deletes every cookie filed under `host`, and answers with how many went.
///
/// One `DeleteCookie` per cookie, not `DeleteCookies(name, uri)`. That call
/// takes the cookie's *name* as its first argument and the browser was
/// passing null for it, meaning "no name", which matches nothing — the
/// button had never removed a single cookie. Deleting the objects the
/// enumeration already hands back also makes "this row" mean exactly the
/// cookies the row counted, rather than whatever a URI happens to match.
#[cfg(windows)]
#[tauri::command]
pub async fn clear_site_cookies(
    app: AppHandle,
    host: String,
    with_parents: Option<bool>,
) -> Result<usize, String> {
    let host = normalise_host(&host);
    let with_parents = with_parents.unwrap_or(false);
    let active_id = app.state::<BrowserState>().any_ordinary_active_tab();
    let Some(active_id) = active_id else {
        return Err("There is no open tab to reach the cookie store through.".into());
    };
    let webview = app
        .get_webview(&tab_webview_label(&active_id))
        .ok_or("no active webview")?;

    let (tx, rx) = tokio::sync::oneshot::channel();
    let tx = std::sync::Arc::new(std::sync::Mutex::new(Some(tx)));
    let host_for_store = host.clone();
    webview
        .with_webview(move |platform_webview| {
            let host = host_for_store;
            let send = move |value: Result<usize, String>| {
                if let Ok(mut slot) = tx.lock() {
                    if let Some(tx) = slot.take() {
                        let _ = tx.send(value);
                    }
                }
            };
            let Ok(webview2) = (unsafe { platform_webview.controller().CoreWebView2() }) else {
                send(Err("no WebView2 on the active tab".to_string()));
                return;
            };
            let Ok(webview2_2) = webview2.cast::<ICoreWebView2_2>() else {
                send(Err(
                    "this WebView2 runtime has no cookie manager".to_string()
                ));
                return;
            };
            let Ok(manager) = (unsafe { webview2_2.CookieManager() }) else {
                send(Err("could not reach the cookie manager".to_string()));
                return;
            };
            let manager_for_handler = manager.clone();
            let host = host.clone();
            let handler = GetCookiesCompletedHandler::create(Box::new(move |result, list| {
                if let Err(e) = result {
                    send(Err(e.to_string()));
                    return Ok(());
                }
                let Some(list) = list else {
                    send(Ok(0));
                    return Ok(());
                };
                let mut count = 0u32;
                let _ = unsafe { list.Count(&mut count) };
                let mut deleted = 0usize;
                for i in 0..count {
                    let Ok(cookie) = (unsafe { list.GetValueAtIndex(i) }) else {
                        continue;
                    };
                    let mut raw = windows::core::PWSTR::null();
                    if unsafe { cookie.Domain(&mut raw) }.is_err() {
                        continue;
                    }
                    let domain = normalise_host(&webview2_com::take_pwstr(raw));
                    if !cookie_applies(&domain, &host, with_parents) {
                        continue;
                    }
                    if unsafe { manager_for_handler.DeleteCookie(&cookie) }.is_ok() {
                        deleted += 1;
                    }
                }
                send(Ok(deleted));
                Ok(())
            }));
            let _ = unsafe { manager.GetCookies(windows::core::PCWSTR::null(), &handler) };
        })
        .map_err(|e| e.to_string())?;

    let deleted = rx.await.map_err(|e| e.to_string())??;
    log::info!("cleared {deleted} cookies for {host}");
    Ok(deleted)
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn clear_site_cookies(
    _app: AppHandle,
    _host: String,
    _with_parents: Option<bool>,
) -> Result<usize, String> {
    Ok(0)
}

/// Sites with stored cookies, largest first — the summary the page opens on.
#[tauri::command]
pub async fn list_site_data(app: AppHandle) -> Result<Vec<SiteData>, String> {
    let cookies = all_cookies(&app).await?;
    let mut by_host: BTreeMap<String, SiteData> = BTreeMap::new();
    for cookie in cookies {
        let host = normalise_host(&cookie.domain);
        let entry = by_host.entry(host.clone()).or_insert(SiteData {
            host,
            cookies: 0,
            bytes: 0,
            persistent: 0,
        });
        entry.cookies += 1;
        entry.bytes +=
            cookie.name.len() + cookie.value.len() + cookie.domain.len() + cookie.path.len();
        if cookie.expires.is_some() {
            entry.persistent += 1;
        }
    }
    let mut sites: Vec<SiteData> = by_host.into_values().collect();
    sites.sort_by(|a, b| b.bytes.cmp(&a.bytes).then_with(|| a.host.cmp(&b.host)));
    Ok(sites)
}

/// The individual cookies one site has stored — what the row expands to.
#[tauri::command]
pub async fn list_site_cookies(app: AppHandle, host: String) -> Result<Vec<SiteCookie>, String> {
    let host = normalise_host(&host);
    let mut cookies: Vec<SiteCookie> = all_cookies(&app)
        .await?
        .into_iter()
        .filter(|cookie| normalise_host(&cookie.domain) == host)
        .collect();
    cookies.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(cookies)
}

/// Asks a tab that has `host` open how much it is using for everything
/// cookies are not — localStorage, IndexedDB, Cache Storage — via the page's
/// own `navigator.storage.estimate()`.
///
/// There is no host-side API for this: the figure exists only inside the
/// origin. So the request goes to the page and the answer comes back as the
/// `site-storage-estimate` event, the same request/report shape
/// `commands::insight` uses for the DOM tree. Silently does nothing when no
/// tab has the site open — the UI says so in words rather than showing a
/// zero it cannot stand behind.
#[tauri::command]
pub fn request_site_storage_estimate(app: AppHandle, host: String) -> Result<(), String> {
    let host = normalise_host(&host);
    let tabs = app.state::<BrowserState>().tabs.lock().clone();
    let Some(tab) = tabs.into_iter().find(|tab| {
        host_of(&tab.url).is_some_and(|h| h == host || h.ends_with(&format!(".{host}")))
    }) else {
        return Ok(());
    };
    let Some(webview) = app.get_webview(&tab_webview_label(&tab.id)) else {
        return Ok(());
    };
    webview.eval(ESTIMATE_SCRIPT).map_err(|e| e.to_string())
}

/// Runs in the page. Reports through the page bridge rather than returning,
/// because `eval` has no return path — see `request_site_storage_estimate`.
const ESTIMATE_SCRIPT: &str = r#"
(function () {
  var report = function (usage) {
    try {
      window.__TAURI__.core.invoke('plugin:page-bridge|report_storage_estimate', {
        usage: usage,
      });
    } catch (e) {}
  };
  try {
    if (navigator.storage && navigator.storage.estimate) {
      navigator.storage.estimate().then(function (e) {
        report(typeof e.usage === 'number' ? e.usage : -1);
      }, function () {
        report(-1);
      });
    } else {
      report(-1);
    }
  } catch (e) {
    report(-1);
  }
})();
"#;

/// Asks a tab that has `host` open to empty everything it stores locally:
/// `localStorage`, `sessionStorage`, its IndexedDB databases and its Cache
/// Storage entries.
///
/// The one honest way to reach that data. `ClearBrowsingData` is
/// browser-wide and takes a kind, not a host, so "clear this site" through
/// the host API would mean clearing every site — which is not what any
/// button next to one site's name can be allowed to do. The page can do it
/// for its own origin, and only its own.
///
/// Cookies are not touched here: they belong to `clear_site_data`, which
/// works whether or not the site is open, and doing both from one place
/// would make the working half depend on the other half's tab.
#[tauri::command]
pub fn request_site_storage_clear(app: AppHandle, host: String) -> Result<(), String> {
    let host = normalise_host(&host);
    let tabs = app.state::<BrowserState>().tabs.lock().clone();
    let Some(tab) = tabs.into_iter().find(|tab| {
        host_of(&tab.url).is_some_and(|h| h == host || h.ends_with(&format!(".{host}")))
    }) else {
        return Err(
            "Open the site in a tab first – its stored data can only be cleared from inside it."
                .into(),
        );
    };
    let webview = app
        .get_webview(&tab_webview_label(&tab.id))
        .ok_or("that tab has no webview")?;
    log::info!("clearing local storage for {host} via tab {}", tab.id);
    webview.eval(CLEAR_SCRIPT).map_err(|e| e.to_string())
}

/// Runs in the page. Reports afterwards through the same estimate path, so
/// the row's figure comes back as whatever is actually left rather than an
/// assumed zero — a database still held open by the page will not vanish,
/// and saying so is better than claiming it did.
const CLEAR_SCRIPT: &str = r#"
(function () {
  var done = function () {
    try {
      if (navigator.storage && navigator.storage.estimate) {
        navigator.storage.estimate().then(function (e) {
          window.__TAURI__.core.invoke('plugin:page-bridge|report_storage_estimate', {
            usage: typeof e.usage === 'number' ? e.usage : -1,
          });
        });
      }
    } catch (e) {}
  };
  try { localStorage.clear(); } catch (e) {}
  try { sessionStorage.clear(); } catch (e) {}
  var pending = [];
  try {
    if (window.caches && caches.keys) {
      pending.push(caches.keys().then(function (keys) {
        return Promise.all(keys.map(function (k) { return caches.delete(k); }));
      }));
    }
  } catch (e) {}
  try {
    if (indexedDB.databases) {
      pending.push(indexedDB.databases().then(function (dbs) {
        return Promise.all(dbs.map(function (db) {
          return new Promise(function (resolve) {
            if (!db.name) return resolve();
            var request = indexedDB.deleteDatabase(db.name);
            // `blocked` fires when another tab still holds the database
            // open; resolving anyway keeps one stubborn database from
            // hanging the whole operation.
            request.onsuccess = request.onerror = request.onblocked = function () { resolve(); };
          });
        }));
      }));
    }
  } catch (e) {}
  Promise.all(pending).then(done, done);
})();
"#;

/// The page's answer to `request_site_storage_estimate`.
///
/// The host is re-derived from the calling webview's own URL, never taken
/// from the page: a site being asked about itself must not be able to file
/// its figure under someone else's name. `-1` is the page saying it cannot
/// tell (no Storage API, or the call was refused), which travels as `null`.
#[tauri::command]
pub fn report_storage_estimate(
    app: AppHandle,
    webview: tauri::Webview,
    usage: f64,
) -> Result<(), String> {
    let id = crate::suspension::tab_id_from_label(&webview)?;
    let url = app
        .state::<BrowserState>()
        .tabs
        .lock()
        .iter()
        .find(|tab| tab.id == id)
        .map(|tab| tab.url.clone());
    let Some(reporting_host) = url.as_deref().and_then(host_of) else {
        return Ok(());
    };
    let host = parent_host(&reporting_host).unwrap_or(reporting_host);
    let _ = app.emit(
        "site-storage-estimate",
        serde_json::json!({
            "host": host,
            "usage": if usage < 0.0 { None } else { Some(usage) },
        }),
    );
    Ok(())
}

/// `www.example.com` -> `example.com`; anything already at two labels (or
/// fewer) is left alone. Deliberately a shape check, not a public-suffix
/// lookup: this only decides which row a storage figure is filed under, and
/// being wrong about `co.uk` costs a number in the wrong row, not a leak.
fn parent_host(host: &str) -> Option<String> {
    let labels: Vec<&str> = host.split('.').collect();
    if labels.len() <= 2 {
        return None;
    }
    Some(labels[1..].join("."))
}

fn host_of(url: &str) -> Option<String> {
    tauri::Url::parse(url)
        .ok()?
        .host_str()
        .map(|host| host.to_ascii_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_address_bar_clear_reaches_the_parent_domain_cookies() {
        assert!(cookie_applies("youtube.com", "www.youtube.com", true));
        assert!(cookie_applies("www.youtube.com", "www.youtube.com", true));
        assert!(!cookie_applies("youtube.com", "www.youtube.com", false));
        // Not a sibling, not a lookalike, not a bare suffix.
        assert!(!cookie_applies("m.youtube.com", "www.youtube.com", true));
        assert!(!cookie_applies("tube.com", "www.youtube.com", true));
        assert!(!cookie_applies("com", "www.youtube.com", true));
    }

    /// A cookie is filed under the site, while the tab measuring its storage
    /// is usually on a subdomain of it — the figure has to reach the row it
    /// was asked for.
    #[test]
    fn a_subdomain_reports_under_the_site_it_belongs_to() {
        assert_eq!(
            parent_host("www.example.com").as_deref(),
            Some("example.com")
        );
        assert_eq!(
            parent_host("app.mail.example.com").as_deref(),
            Some("mail.example.com")
        );
        assert_eq!(parent_host("example.com"), None);
        assert_eq!(parent_host("localhost"), None);
    }

    /// The leading dot in a cookie domain is not a different site.
    #[test]
    fn a_cookie_domain_is_normalised_to_its_host() {
        assert_eq!(normalise_host(".Example.COM"), "example.com");
        assert_eq!(normalise_host("example.com"), "example.com");
    }
}

/// The tab whose WebView2 is used to reach the profile's cookie store.
///
/// Any live one will do — the store belongs to the profile, not to a page —
/// which is also why there is nothing to ask when no tab is open.
#[cfg(windows)]
fn active_webview(app: &AppHandle) -> Result<tauri::Webview, String> {
    let active_id = app.state::<BrowserState>().any_ordinary_active_tab();
    let active_id = active_id.ok_or("There is no open tab to reach the cookie store through.")?;
    app.get_webview(&tab_webview_label(&active_id))
        .ok_or_else(|| "no active webview".to_string())
}

#[cfg(windows)]
fn cookie_manager(
    platform_webview: tauri::webview::PlatformWebview,
) -> Option<webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2CookieManager> {
    let webview2 = unsafe { platform_webview.controller().CoreWebView2() }.ok()?;
    let webview2_2 = webview2.cast::<ICoreWebView2_2>().ok()?;
    unsafe { webview2_2.CookieManager() }.ok()
}

/// Reads one PWSTR-returning accessor off a cookie.
#[cfg(windows)]
fn cookie_field(
    read: impl Fn(&mut windows::core::PWSTR) -> windows::core::Result<()>,
) -> Option<String> {
    let mut raw = windows::core::PWSTR::null();
    read(&mut raw).ok()?;
    Some(webview2_com::take_pwstr(raw))
}

/// Whether a cookie is the one a row names.
///
/// All three parts, because that triple is the store's own identity for a
/// cookie. Name alone is not enough: a site routinely holds several of the
/// same name on different paths, or on the bare domain and a subdomain, and
/// matching on the name would act on whichever happened to come first.
#[cfg(windows)]
fn cookie_matches(
    cookie: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Cookie,
    host: &str,
    name: &str,
    path: &str,
) -> bool {
    let domain = cookie_field(|out| unsafe { cookie.Domain(out) });
    let cookie_name = cookie_field(|out| unsafe { cookie.Name(out) });
    let cookie_path = cookie_field(|out| unsafe { cookie.Path(out) });

    domain.map(|d| normalise_host(&d)).as_deref() == Some(host)
        && cookie_name.as_deref() == Some(name)
        && cookie_path.as_deref() == Some(path)
}

/// Deletes exactly one cookie, identified by name, domain and path together
/// — see `cookie_matches` for why all three.
#[cfg(windows)]
#[tauri::command]
pub async fn delete_site_cookie(
    app: AppHandle,
    host: String,
    name: String,
    path: String,
) -> Result<bool, String> {
    let host = normalise_host(&host);
    let webview = active_webview(&app)?;

    let (tx, rx) = tokio::sync::oneshot::channel();
    let tx = std::sync::Arc::new(std::sync::Mutex::new(Some(tx)));
    webview
        .with_webview(move |platform_webview| {
            let send = move |value: Result<bool, String>| {
                if let Ok(mut slot) = tx.lock() {
                    if let Some(tx) = slot.take() {
                        let _ = tx.send(value);
                    }
                }
            };
            let Some(manager) = cookie_manager(platform_webview) else {
                send(Err("could not reach the cookie manager".to_string()));
                return;
            };
            let manager_for_handler = manager.clone();
            let handler = GetCookiesCompletedHandler::create(Box::new(move |result, list| {
                if let Err(e) = result {
                    send(Err(e.to_string()));
                    return Ok(());
                }
                let Some(list) = list else {
                    send(Ok(false));
                    return Ok(());
                };
                let mut count = 0u32;
                let _ = unsafe { list.Count(&mut count) };
                for i in 0..count {
                    let Ok(cookie) = (unsafe { list.GetValueAtIndex(i) }) else {
                        continue;
                    };
                    if !cookie_matches(&cookie, &host, &name, &path) {
                        continue;
                    }
                    let deleted = unsafe { manager_for_handler.DeleteCookie(&cookie) }.is_ok();
                    send(Ok(deleted));
                    return Ok(());
                }
                send(Ok(false));
                Ok(())
            }));
            let _ = unsafe { manager.GetCookies(windows::core::PCWSTR::null(), &handler) };
        })
        .map_err(|e| e.to_string())?;

    rx.await.map_err(|e| e.to_string())?
}

/// Creates a cookie, or replaces the one with the same name, domain and path.
///
/// `AddOrUpdateCookie` is what makes "add" and "edit" one operation: the
/// store keys on that triple, so overwriting is the only way an edit can be
/// expressed at all.
///
/// `expires` is seconds since the epoch. `None` leaves the cookie as
/// `CreateCookie` made it — a session cookie — which is what clearing the
/// expiry field means.
///
/// `domain` is taken **verbatim**, leading dot and all, and deliberately not
/// normalised. A cookie on `.example.com` (every subdomain) and one on
/// `example.com` (that host only) are two different cookies to the store.
/// Normalising here stripped the dot, so saving an edited `.example.com`
/// cookie wrote a *new* host-only one and left the original untouched: the
/// list grew a duplicate row and the site went on sending the old value, so
/// editing a value appeared to do nothing at all.
///
/// The eight parameters are the cookie itself. A Tauri command's parameter
/// list *is* its IPC payload, so folding them into a struct would change the
/// shape the frontend sends without making either side simpler.
#[cfg(windows)]
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn save_site_cookie(
    app: AppHandle,
    domain: String,
    name: String,
    value: String,
    path: String,
    expires: Option<f64>,
    secure: bool,
    http_only: bool,
) -> Result<(), String> {
    if name.trim().is_empty() {
        return Err("A cookie needs a name.".into());
    }
    let host = domain.trim().to_ascii_lowercase();
    if host.is_empty() {
        return Err("A cookie needs a domain.".into());
    }
    let path = if path.trim().is_empty() {
        "/".to_string()
    } else {
        path
    };
    let webview = active_webview(&app)?;

    let (tx, rx) = tokio::sync::oneshot::channel();
    let tx = std::sync::Arc::new(std::sync::Mutex::new(Some(tx)));
    webview
        .with_webview(move |platform_webview| {
            let send = move |value: Result<(), String>| {
                if let Ok(mut slot) = tx.lock() {
                    if let Some(tx) = slot.take() {
                        let _ = tx.send(value);
                    }
                }
            };
            let Some(manager) = cookie_manager(platform_webview) else {
                send(Err("could not reach the cookie manager".to_string()));
                return;
            };
            let created = unsafe {
                manager.CreateCookie(
                    &windows::core::HSTRING::from(&name),
                    &windows::core::HSTRING::from(&value),
                    &windows::core::HSTRING::from(&host),
                    &windows::core::HSTRING::from(&path),
                )
            };
            let Ok(cookie) = created else {
                send(Err(
                    "that cookie could not be created – check the name and domain".into(),
                ));
                return;
            };
            unsafe {
                let _ = cookie.SetIsSecure(secure);
                let _ = cookie.SetIsHttpOnly(http_only);
                if let Some(at) = expires {
                    let _ = cookie.SetExpires(at);
                }
                if manager.AddOrUpdateCookie(&cookie).is_err() {
                    send(Err("the cookie store refused that cookie".into()));
                    return;
                }
            }
            send(Ok(()));
        })
        .map_err(|e| e.to_string())?;

    rx.await.map_err(|e| e.to_string())?
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn delete_site_cookie(
    _app: AppHandle,
    _host: String,
    _name: String,
    _path: String,
) -> Result<bool, String> {
    Ok(false)
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn save_site_cookie(
    _app: AppHandle,
    _domain: String,
    _name: String,
    _value: String,
    _path: String,
    _expires: Option<f64>,
    _secure: bool,
    _http_only: bool,
) -> Result<(), String> {
    Ok(())
}
