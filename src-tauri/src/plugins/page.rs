//! Serves a plugin's own files to the sandboxed frame that shows its page.
//!
//! A plugin page is third-party code, so it never runs in the browser's own
//! origin and has no IPC. The tab shows the browser's `plugin-page.html`
//! shell, which puts the plugin's page in
//! `<iframe sandbox="allow-scripts" src="http://drift-plugin.localhost/<id>/<file>">`.
//! This is the handler behind that address.
//!
//! * Only `/<id>/<file>`: one plugin id and one plain file name, nothing else.
//! * Only for an enabled plugin that holds the `ui` permission.
//! * Only web asset types. `storage.json`, which sits in the same directory,
//!   is not one of them, and neither is any other `.json`.
//! * Every response carries a CSP of its own with `sandbox allow-scripts`, so
//!   even a document loaded straight into a tab would get an opaque origin, no
//!   network and no `eval`.

use std::borrow::Cow;

use tauri::http::{header, Request, Response, StatusCode};
use tauri::{AppHandle, Manager};

use super::manifest::{is_safe_relative_file, is_valid_id, PluginPermission};
use super::storage::PluginsState;

pub const SCHEME: &str = "drift-plugin";

/// The host the scheme is reached at on Windows (`http://drift-plugin.localhost`).
pub const HOST: &str = "drift-plugin.localhost";

/// True for the host plugin pages are served from. Requests to it are answered
/// by `respond` and never leave the machine, so the request filter leaves them
/// alone (HTTPS-only mode must not turn them into `https://` requests).
pub fn is_own_host(host: &str) -> bool {
    host.eq_ignore_ascii_case(HOST)
}

const CSP: &str = "sandbox allow-scripts; default-src 'none'; script-src 'self'; \
style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; \
base-uri 'none'; form-action 'none'";

/// `/<id>/<file>` -> `(id, file)`, or `None` for anything else.
///
/// Percent-escapes are not decoded, so `%2e%2e` stays a literal (and is
/// refused here for the `%`).
pub fn parse_path(path: &str) -> Option<(&str, &str)> {
    let rest = path.strip_prefix('/')?;
    let (id, file) = rest.split_once('/')?;
    if !is_valid_id(id) || !is_safe_relative_file(file) || file.contains('%') {
        return None;
    }
    Some((id, file))
}

/// The content type for a servable file name, or `None` if the type is not
/// one a plugin page may load.
pub fn content_type(file: &str) -> Option<&'static str> {
    let (_, extension) = file.rsplit_once('.')?;
    Some(match extension.to_ascii_lowercase().as_str() {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        _ => return None,
    })
}

fn reply(status: StatusCode, content_type: &str, body: Vec<u8>) -> Response<Cow<'static, [u8]>> {
    let mut builder = Response::builder().status(status);
    // A toolbar icon is drawn as a CSS mask so it takes the theme's colour, and
    // a mask image is fetched with CORS. Icons only: scripts and pages stay
    // unreadable from other origins.
    if content_type == "image/svg+xml" {
        builder = builder.header("Access-Control-Allow-Origin", "*");
    }
    builder
        .header(header::CONTENT_TYPE, content_type)
        .header("Content-Security-Policy", CSP)
        .header("X-Content-Type-Options", "nosniff")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Cow::Owned(body))
        .expect("static response headers are valid")
}

fn not_found() -> Response<Cow<'static, [u8]>> {
    reply(StatusCode::NOT_FOUND, "text/plain", b"not found".to_vec())
}

/// The script every plugin page includes to reach the browser; served by the
/// browser itself, so a plugin cannot ship its own file under this name.
pub const CLIENT_FILE: &str = "drift-page.js";
const CLIENT_JS: &str = include_str!("page_client.js");

/// Whether `file` is one of the icons the plugin's own manifest names (its
/// icon, its toolbar button's, an extra button's).
fn is_declared_icon(state: &PluginsState, id: &str, file: &str) -> bool {
    let Some(plugin) = state.get(id) else {
        return false;
    };
    let manifest = plugin.manifest;
    let named = |icon: &Option<String>| icon.as_deref() == Some(file);
    named(&manifest.icon)
        || manifest.ui.as_ref().is_some_and(|ui| {
            ui.toolbar_button.as_ref().is_some_and(|b| named(&b.icon))
                || ui.extra_buttons.iter().any(|b| named(&b.icon))
        })
}

/// The file for `id`/`file`, if that plugin is allowed to serve it at all.
///
/// A plugin's declared icons are the one exception to "enabled plugins only":
/// the Extensions page draws them for a plugin that has just been installed or
/// is switched off, and a 404 there is remembered as "no icon" (the puzzle
/// piece) until the page is reopened. An icon is only an image, never code.
fn read_file(state: &PluginsState, id: &str, file: &str) -> Option<(&'static str, Vec<u8>)> {
    let kind = content_type(file)?;
    let icon = kind.starts_with("image/") && is_declared_icon(state, id, file);
    if !icon && !state.has_permission(id, PluginPermission::Ui) {
        return None;
    }
    if file == CLIENT_FILE {
        return Some((kind, CLIENT_JS.as_bytes().to_vec()));
    }
    let path = state.resolve_plugin_file(id, file)?;
    let bytes = std::fs::read(path).ok()?;
    Some((kind, bytes))
}

pub fn respond(app: &AppHandle, request: Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    let Some((id, file)) = parse_path(request.uri().path()) else {
        return not_found();
    };
    match read_file(&app.state::<PluginsState>(), id, file) {
        Some((kind, bytes)) => reply(StatusCode::OK, kind, bytes),
        None => not_found(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugins::manifest::{BackgroundEntry, PluginManifest, UiEntry};

    #[test]
    fn only_an_id_and_a_plain_file_name_parse() {
        assert_eq!(parse_path("/notes/page.html"), Some(("notes", "page.html")));
        for bad in [
            "/",
            "/notes",
            "/notes/",
            "//page.html",
            "/notes/../page.html",
            "/notes/sub/page.html",
            "/../page.html",
            "/notes/%2e%2e",
            "/no tes/page.html",
            "/notes/C:\\page.html",
            "/notes/a\\b.html",
        ] {
            assert_eq!(parse_path(bad), None, "{bad:?} parsed");
        }
    }

    #[test]
    fn data_files_are_not_servable() {
        assert!(content_type("storage.json").is_none());
        assert!(content_type("plugin.json").is_none());
        assert!(content_type("background.js").is_some());
        assert!(content_type("noextension").is_none());
        assert!(content_type("page.html").is_some());
    }

    fn installed(dir: &tempfile::TempDir, enabled: bool) -> PluginsState {
        let state = PluginsState::load(dir.path().to_path_buf());
        let source = dir.path().join("source");
        std::fs::create_dir_all(&source).unwrap();
        std::fs::write(source.join("page.html"), "<p>hi</p>").unwrap();
        std::fs::write(source.join("storage.json"), "{\"secret\":1}").unwrap();
        std::fs::write(source.join("icon.svg"), "<svg/>").unwrap();
        std::fs::write(source.join("other.svg"), "<svg/>").unwrap();
        let manifest = PluginManifest {
            id: "notes".into(),
            name: "Notes".into(),
            version: "1.0.0".into(),
            description: String::new(),
            names: Default::default(),
            descriptions: Default::default(),
            author: String::new(),
            min_browser_version: None,
            permissions: vec![PluginPermission::Ui],
            background: Some(BackgroundEntry {
                script: "background.js".into(),
            }),
            content_scripts: vec![],
            icon: Some("icon.svg".into()),
            ui: Some(UiEntry {
                page: Some("page.html".into()),
                ..Default::default()
            }),
        };
        state.install(manifest, &source).unwrap();
        if enabled {
            state.set_enabled("notes", true).unwrap();
        }
        state
    }

    #[test]
    fn a_page_is_served_only_while_the_plugin_is_enabled_with_ui() {
        let dir = tempfile::tempdir().unwrap();
        let state = installed(&dir, false);
        assert!(read_file(&state, "notes", "page.html").is_none());

        state.set_enabled("notes", true).unwrap();
        let (kind, bytes) = read_file(&state, "notes", "page.html").unwrap();
        assert!(kind.starts_with("text/html"));
        assert_eq!(bytes, b"<p>hi</p>");
    }

    /// The Extensions page draws a plugin's icon right after it is installed, while
    /// it is still switched off; a 404 there stayed a puzzle piece until reopened.
    #[test]
    fn a_declared_icon_is_served_even_while_the_plugin_is_off() {
        let dir = tempfile::tempdir().unwrap();
        let state = installed(&dir, false);
        let (kind, bytes) = read_file(&state, "notes", "icon.svg").unwrap();
        assert_eq!(kind, "image/svg+xml");
        assert_eq!(bytes, b"<svg/>");
        // Only the icons the manifest names, and only images: nothing else of an off plugin.
        assert!(read_file(&state, "notes", "other.svg").is_none());
        assert!(read_file(&state, "notes", "page.html").is_none());
        assert!(read_file(&state, "notes", "storage.json").is_none());
        assert!(read_file(&state, "notes", CLIENT_FILE).is_none());
        // And not for a plugin that is not installed.
        assert!(read_file(&state, "ghost", "icon.svg").is_none());
    }

    #[test]
    fn the_client_script_is_the_browsers_own_and_needs_ui_too() {
        let dir = tempfile::tempdir().unwrap();
        let state = installed(&dir, false);
        assert!(read_file(&state, "notes", CLIENT_FILE).is_none());

        state.set_enabled("notes", true).unwrap();
        let (kind, bytes) = read_file(&state, "notes", CLIENT_FILE).unwrap();
        assert!(kind.starts_with("text/javascript"));
        assert!(String::from_utf8(bytes).unwrap().contains("driftPlugin"));
    }

    #[test]
    fn the_storage_file_next_to_the_page_is_never_served() {
        let dir = tempfile::tempdir().unwrap();
        let state = installed(&dir, true);
        assert!(read_file(&state, "notes", "storage.json").is_none());
        assert!(read_file(&state, "other", "page.html").is_none());
    }
}
