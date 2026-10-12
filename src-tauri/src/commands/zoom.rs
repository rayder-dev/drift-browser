use tauri::{AppHandle, Emitter, Manager};

use crate::settings::storage::{SettingsState, ZOOM_MAX, ZOOM_MIN};
use crate::state::browser_state::BrowserState;
use crate::state::tab_state::tab_webview_label;

fn tab_webview(app: &AppHandle, id: &str) -> Result<tauri::Webview, String> {
    app.get_webview(&tab_webview_label(id))
        .ok_or_else(|| "tab webview not found".to_string())
}

/// The site key a zoom level is remembered under: scheme + host, so
/// `https://example.com/a` and `https://example.com/b` share one level (what
/// "zoom for this site" means everywhere else) while http and https stay
/// distinct. `None` for anything without a real origin — internal pages have
/// no site to remember a level for.
pub fn origin_of(url: &str) -> Option<String> {
    let parsed = tauri::Url::parse(url).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    let host = parsed.host_str()?;
    Some(format!("{}://{}", parsed.scheme(), host))
}

/// The URL a tab is currently on, as recorded in `BrowserState` — `None` for
/// an incognito tab, whose sites must not be written into `settings.json`:
/// zooming a page in a private tab left its origin in `site_zoom` on disk
/// for good. The level still applies to the tab itself (`zoom_factors`).
fn tab_url(app: &AppHandle, id: &str) -> Option<String> {
    app.state::<BrowserState>()
        .tabs
        .lock()
        .iter()
        .find(|t| t.id == id && !t.incognito)
        .map(|t| t.url.clone())
}

/// Records `factor` for the site a tab is on, or forgets it when the level
/// is back to the configured default — an entry that says "this site uses
/// the default" is the same as no entry, and keeping it would make the
/// remembered-sites list grow with every site ever zoomed and un-zoomed.
fn remember_for_site(app: &AppHandle, id: &str, factor: f64) {
    let Some(origin) = tab_url(app, id).as_deref().and_then(origin_of) else {
        return;
    };
    let settings_state = app.state::<SettingsState>();
    let updated = {
        let mut settings = settings_state.settings.lock();
        if !settings.remember_zoom_per_site {
            return;
        }
        if (factor - settings.default_zoom).abs() < f64::EPSILON {
            settings.site_zoom.remove(&origin);
        } else {
            settings.site_zoom.insert(origin, factor);
        }
        settings_state.save(&settings);
        settings.clone()
    };
    let _ = app.emit("settings-changed", &updated);
}

/// The zoom factor to apply to a tab that has just finished loading
/// `loaded_url`: a level remembered for that site, else the level the tab
/// was manually set to, else the configured default (skipped entirely when
/// that is 100%, so an untouched setup does no work at all).
pub fn factor_for_load(app: &AppHandle, tab_id: &str, loaded_url: &str) -> Option<f64> {
    let (remember, default_zoom, site) = {
        let settings = app.state::<SettingsState>();
        let settings = settings.settings.lock();
        let site = origin_of(loaded_url).and_then(|origin| {
            settings
                .remember_zoom_per_site
                .then(|| settings.site_zoom.get(&origin).copied())
                .flatten()
        });
        (settings.remember_zoom_per_site, settings.default_zoom, site)
    };
    if let Some(factor) = site {
        app.state::<BrowserState>()
            .zoom_factors
            .lock()
            .insert(tab_id.to_string(), factor);
        return Some(factor);
    }

    // Remembering per site means a site with nothing remembered is at the
    // default. The tab's own level is the previous site's: leaving it in
    // place opened every next site at whatever the last one was zoomed to --
    // and, through `ZoomFactorChanged`, remembered it for that site too.
    if remember {
        let current = app
            .state::<BrowserState>()
            .zoom_factors
            .lock()
            .insert(tab_id.to_string(), default_zoom);
        let unchanged = current.map_or(default_zoom == 1.0, |c| (c - default_zoom).abs() < 1e-9);
        return (!unchanged).then_some(default_zoom);
    }

    let manual = app
        .state::<BrowserState>()
        .zoom_factors
        .lock()
        .get(tab_id)
        .copied();
    manual.or((default_zoom != 1.0).then_some(default_zoom))
}

#[tauri::command]
pub fn set_zoom(app: AppHandle, id: String, factor: f64) -> Result<(), String> {
    let factor = factor.clamp(ZOOM_MIN, ZOOM_MAX);
    let webview = tab_webview(&app, &id)?;

    app.state::<BrowserState>()
        .zoom_factors
        .lock()
        .insert(id.clone(), factor);
    remember_for_site(&app, &id, factor);

    #[cfg(windows)]
    {
        webview
            .with_webview(move |platform_webview| unsafe {
                let _ = platform_webview.controller().SetZoomFactor(factor);
            })
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(windows))]
    {
        let _ = webview;
    }

    Ok(())
}

#[tauri::command]
pub fn get_zoom(app: AppHandle, id: String) -> Result<f64, String> {
    Ok(app
        .state::<BrowserState>()
        .zoom_factors
        .lock()
        .get(&id)
        .copied()
        .unwrap_or(1.0))
}

/// Back to the configured default (not hard-coded 100%) — and that also
/// drops whatever was remembered for this site, which is what a user
/// resetting zoom on a site they'd zoomed before is asking for.
#[tauri::command]
pub fn reset_zoom(app: AppHandle, id: String) -> Result<(), String> {
    let default_zoom = app.state::<SettingsState>().settings.lock().default_zoom;
    set_zoom(app, id, default_zoom)
}

/// Makes the engine's own Ctrl+scroll zoom count.
///
/// WebView2 ships zoom control switched on (`IsZoomControlEnabled` defaults
/// to true), so Ctrl+scroll and Ctrl+plus in a page have always worked —
/// they just went nowhere. The app kept its own idea of the level in
/// `BrowserState::zoom_factors` and re-applied it on every page load
/// (`factor_for_load`), so a level set by scrolling was silently thrown away
/// at the next navigation, never remembered for the site the way a level set
/// from the menu is, and never shown in the toolbar's readout. It looked
/// like zoom that forgot itself at random.
///
/// Subscribing to `ZoomFactorChanged` closes that: however the level was
/// changed, it lands in the same state and takes the same path as
/// `set_zoom`.
///
/// The event also fires for the app's *own* `SetZoomFactor` calls, which is
/// harmless — recording the value that was just recorded is idempotent, and
/// `remember_for_site` is the same call `set_zoom` already made.
#[cfg(windows)]
pub fn install_zoom_tracking(webview: &tauri::Webview, app: AppHandle, tab_id: String) {
    use webview2_com::ZoomFactorChangedEventHandler;

    let _ = webview.with_webview(move |platform_webview| {
        let controller = platform_webview.controller();
        let handler = ZoomFactorChangedEventHandler::create(Box::new(move |sender, _args| {
            let Some(sender) = sender else {
                return Ok(());
            };
            let mut factor = 1.0f64;
            unsafe {
                if sender.ZoomFactor(&mut factor).is_err() {
                    return Ok(());
                }
            }
            record_zoom(&app, &tab_id, factor);
            Ok(())
        }));
        let mut token = 0i64;
        unsafe {
            let _ = controller.add_ZoomFactorChanged(&handler, &mut token);
        }
    });
}

#[cfg(not(windows))]
pub fn install_zoom_tracking(_webview: &tauri::Webview, _app: AppHandle, _tab_id: String) {}

/// Records a level that arrived from outside `set_zoom`, and tells the
/// chrome so the toolbar readout follows.
fn record_zoom(app: &AppHandle, tab_id: &str, factor: f64) {
    let factor = factor.clamp(ZOOM_MIN, ZOOM_MAX);
    {
        let state = app.state::<BrowserState>();
        let mut factors = state.zoom_factors.lock();
        if factors
            .get(tab_id)
            .is_some_and(|f| (f - factor).abs() < 1e-9)
        {
            return;
        }
        factors.insert(tab_id.to_string(), factor);
    }
    remember_for_site(app, tab_id, factor);
    crate::browser_window::emit_to_tab_window(app, tab_id, "tab-zoom-changed", serde_json::json!({ "id": tab_id, "factor": factor }),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remembers_zoom_per_site_not_per_page() {
        assert_eq!(
            origin_of("https://example.com/a?b=c#d").as_deref(),
            Some("https://example.com")
        );
        assert_eq!(
            origin_of("https://example.com/other").as_deref(),
            Some("https://example.com")
        );
    }

    #[test]
    fn http_and_https_are_separate_sites() {
        assert_eq!(
            origin_of("http://example.com/").as_deref(),
            Some("http://example.com")
        );
        assert_ne!(
            origin_of("http://example.com/"),
            origin_of("https://example.com/")
        );
    }

    /// Internal pages and unparseable URLs have no site to remember against.
    #[test]
    fn pages_without_a_real_origin_are_not_remembered() {
        assert!(origin_of("browser://newtab").is_none());
        assert!(origin_of("about:blank").is_none());
        assert!(origin_of("not a url").is_none());
    }
}
