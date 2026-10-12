//! A site in a window of its own: no tab strip, no address bar, no browser
//! around it — and, optionally, a desktop shortcut that opens it directly.
//!
//! # Why a real window rather than a tab that hides the chrome
//!
//! The point of this is that the site stops being *in* the browser: it gets
//! its own taskbar button, its own Alt-Tab entry, and a title of its own. A
//! tab with the chrome collapsed would be none of those things. So this is a
//! separate Tauri window pointing straight at the site, and the browser
//! window it was launched from carries on independently.
//!
//! # What such a window can reach
//!
//! Nothing of the browser's. `capabilities/default.json` grants IPC to
//! `windows: ["main"]`, so a window labelled `site-app-*` has no capability
//! at all and `invoke()` from inside it resolves to nothing — the site is
//! remote content and stays as far from the app's command surface as any
//! page in a tab. Navigation away from the site's own host is handed back to
//! the browser (see `build`), which is both what a user expects of an app
//! window and what stops one being turned into a general-purpose browser
//! without the address bar that would show where it had gone.

use std::path::PathBuf;

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

/// Prefix for these windows' labels. Also how `commands::tabs`'s new-window
/// handling and the capability files tell them apart from `main`.
const LABEL_PREFIX: &str = "site-app-";

/// Each open app window's own title, before any block count was added to
/// it -- see `show_blocked_count`.
static TITLES: std::sync::Mutex<Option<std::collections::HashMap<String, String>>> =
    std::sync::Mutex::new(None);

fn titles() -> std::sync::MutexGuard<'static, Option<std::collections::HashMap<String, String>>> {
    TITLES.lock().unwrap_or_else(|e| e.into_inner())
}

/// Puts how many requests the ad blocker has refused in this window into its
/// title bar. A tab shows its count on the shield in the toolbar; an app
/// window has no toolbar, so its blocks were only ever visible as part of
/// the browser-wide total.
pub fn show_blocked_count(app: &AppHandle, label: &str, count: u64) {
    let Some(base) = titles().as_ref().and_then(|m| m.get(label).cloned()) else {
        return;
    };
    let Some(window) = app.get_webview_window(label) else {
        return;
    };
    let title = if crate::ui_text::russian(app) {
        format!("{base} – заблокировано: {count}")
    } else {
        format!("{base} – {count} blocked")
    };
    let _ = window.set_title(&title);
}

/// The argument the desktop shortcut passes. Handled in `lib.rs`'s setup,
/// before the browser proper is shown.
pub const LAUNCH_FLAG: &str = "--app=";

/// Reads a response body up to `max` bytes, aborting the download instead of
/// buffering it in full the moment that would be exceeded.
///
/// Every other network fetch in this codebase enforces a byte cap of its own
/// (`adblock::filter_lists`' `MAX_LIST_BYTES`, `security`'s threat-list
/// downloader, `images`' `MAX_BYTES` for a locally-picked file) — this one
/// didn't, and a site being turned into a desktop app is exactly the kind of
/// site that might be malicious or compromised. Without this, a single
/// gigabytes-long response from the page itself or from any candidate icon
/// URL got buffered whole by `response.bytes()` before anything here got a
/// chance to look at its size, for a feature whose entire output is one
/// small square image. Checked against `Content-Length` first as a cheap
/// rejection, then enforced chunk-by-chunk for a server that lies about (or
/// omits) that header.
async fn capped_bytes(mut response: reqwest::Response, max: usize) -> Option<Vec<u8>> {
    if response
        .content_length()
        .is_some_and(|len| len as usize > max)
    {
        return None;
    }
    let mut buf = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                if buf.len() + chunk.len() > max {
                    return None;
                }
                buf.extend_from_slice(&chunk);
            }
            Ok(None) => return Some(buf),
            Err(_) => return None,
        }
    }
}

fn host_of(url: &tauri::Url) -> String {
    url.host_str().unwrap_or_default().to_ascii_lowercase()
}

/// Whether `a` and `b` belong to one site: the same registrable domain
/// (`m.youtube.com`, `www.youtube.com` and `consent.youtube.com` are all
/// `youtube.com`), or the same host where there is none (an IP address,
/// `localhost`).
///
/// Comparing whole hosts sent a site's own subdomains out of its app window:
/// YouTube's cookie-consent step (`consent.youtube.com`) opened in a browser
/// tab and left the app window blank, waiting on a page it no longer had.
fn same_site(a: &tauri::Url, b: &tauri::Url) -> bool {
    let (ha, hb) = (host_of(a), host_of(b));
    if ha == hb {
        return true;
    }
    match (psl::domain_str(&ha), psl::domain_str(&hb)) {
        (Some(da), Some(db)) => da == db,
        _ => false,
    }
}

/// A window title from the URL when the caller has nothing better: the host
/// without `www.`, which is what the site calls itself in every other list
/// in this browser.
pub fn title_for(url: &tauri::Url) -> String {
    let host = host_of(url);
    host.strip_prefix("www.").unwrap_or(&host).to_string()
}

/// Opens `url` in its own window.
///
/// Returns the window label. Repeated calls for the same site focus the
/// window that is already open rather than stacking identical ones — the
/// same thing a taskbar button does, and the behaviour anyone who has
/// double-clicked a shortcut twice expects.
///
/// `quit_when_closed` is for the shortcut launch, where this window is the
/// only one the user can see: the browser window exists but is hidden, so
/// nothing would be left to close the app by once this window goes. See
/// `lib.rs`'s setup for the other half.
///
/// # Built here, not from inside a webview callback
///
/// An earlier attempt borrowed a live tab's `ICoreWebView2Environment` (the
/// way `build_pip_window` borrows its opener's) so the site would share the
/// profile's cookies. Reaching that environment means `with_webview`, whose
/// closure runs as a task on the main thread — and building a window there
/// produced a window whose webview never came up: WebView2 creates its
/// controller asynchronously and needs the message loop to keep pumping,
/// which it cannot do while a task of its own is still running. The result
/// was a white rectangle under a correct title bar. So the window is built
/// straight from whichever thread asked for it, which is what Tauri's own
/// builder expects, and the profile's data directory is named instead.
pub fn open(
    app: &AppHandle,
    url: &tauri::Url,
    title: Option<String>,
    quit_when_closed: bool,
) -> Result<String, String> {
    let label = label_for(url);
    log::info!(
        "site app requested: {} -> {label}",
        crate::url_policy::normalize_host(url.as_str())
    );

    if let Some(existing) = app.get_webview_window(&label) {
        log::info!("site app {label} already open; focusing it");
        let _ = existing.unminimize();
        let _ = existing.set_focus();
        return Ok(label);
    }

    let title = title
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| title_for(url));

    let home = url.clone();
    let app_for_nav = app.clone();
    let (cookie_banners, webrtc_protection, fingerprint_protection) = {
        let state = app.state::<crate::settings::storage::SettingsState>();
        let settings = state.settings.lock();
        (
            settings.block_cookie_banners,
            settings.webrtc_ip_protection,
            settings.fingerprint_protection,
        )
    };
    let mut builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url.clone()))
        // Drops on a page are the page's: Tauri's own drop target takes
        // files only and refuses the rest, which broke every drag and drop
        // inside a site (uploads, boards, reordering). See chrome_drop.rs.
        .disable_drag_drop_handler()
        // The page-side half of ad blocking, which a tab gets from
        // `create_tab` and this window never did: YouTube's in-player ads are
        // not separate requests the network filter can refuse — they are
        // cut out of the player's own data and skipped by these scripts —
        // so YouTube opened "as an app" played every ad. Plus the privacy
        // protections a tab has. The tab-only machinery (find, suspension,
        // Insight) has nothing to do here and stays out.
        .initialization_script(crate::adblock::youtube_ads::BLOCK_SCRIPT)
        .initialization_script(crate::adblock::video_ads::SKIP_SCRIPT)
        .initialization_script(crate::adblock::generic_hide::script())
        .initialization_script(if cookie_banners {
            crate::adblock::cookie_banners::UNLOCK_SCRIPT
        } else {
            ""
        })
        .initialization_script(crate::user_agent::brands_script())
        .initialization_script(crate::webrtc::script(webrtc_protection))
        .initialization_script(crate::fingerprint::script(fingerprint_protection))
        .initialization_script(crate::privacy::script_for(app))
        .title(title.clone())
        .inner_size(1100.0, 760.0)
        .min_inner_size(400.0, 300.0)
        .resizable(true)
        .decorations(true)
        .on_navigation(move |target| {
            if !matches!(target.scheme(), "http" | "https") {
                return true;
            }
            if same_site(target, &home) {
                return true;
            }
            log::info!(
                "site app {}: handing {target} to the browser",
                host_of(&home)
            );
            let _ = app_for_nav.emit(
                "open-new-tab",
                serde_json::json!({ "url": target.as_str() }),
            );
            false
        });

    match app.try_state::<crate::profiles::storage::ProfileWebviewDir>() {
        Some(dir) => {
            builder = builder
                .additional_browser_args(crate::state::browser_state::session_browser_args())
                .data_directory(dir.0.clone());
        }
        None => log::warn!("no profile webview directory yet; {label} opens in its own session"),
    }

    let window = match builder.build() {
        Ok(window) => window,
        Err(e) => {
            log::error!("site app window {label} failed to build: {e}");
            return Err(format!("Couldn’t open that window: {e}"));
        }
    };
    log::info!("site app window {label} opened");
    titles()
        .get_or_insert_with(Default::default)
        .insert(label.clone(), title);
    {
        let app_for_forget = app.clone();
        let label_for_forget = label.clone();
        window.on_window_event(move |event| {
            if !matches!(event, tauri::WindowEvent::Destroyed) {
                return;
            }
            if let Some(map) = titles().as_mut() {
                map.remove(&label_for_forget);
            }
            app_for_forget
                .state::<std::sync::Arc<crate::adblock::engine::AdblockEngine>>()
                .forget_tab(&label_for_forget);
        });
    }

    // The same ad and tracker filtering a tab gets. This window is built on
    // its own path rather than through `create_tab`, and nothing on that path
    // installed the filter — so a site opened "as an app" showed every ad the
    // browser would have blocked in a tab. After `build()`, not inside a
    // webview callback (see above): the controller exists by now.
    #[cfg(windows)]
    {
        use std::sync::Arc;
        let engine = app
            .state::<Arc<crate::adblock::engine::AdblockEngine>>()
            .inner()
            .clone();
        let cname_resolver = app
            .state::<Arc<crate::adblock::cname::CnameResolver>>()
            .inner()
            .clone();
        let threat_list = app
            .state::<Arc<crate::security::ThreatList>>()
            .inner()
            .clone();
        let webview: tauri::Webview = window.as_ref().clone();
        let webview_for_filter = webview.clone();
        let app_for_filter = app.clone();
        let _ = webview.with_webview(move |platform_webview| {
            // `navigator.userAgent` says Drift as it does in a tab (the filter
            // below only covers the request header).
            if let Ok(core) = unsafe { platform_webview.controller().CoreWebView2() } {
                crate::user_agent::install(&core);
                crate::external_scheme::install(&core);
            }
            crate::adblock::webview_filter::install(
                webview_for_filter,
                platform_webview,
                engine,
                cname_resolver,
                threat_list,
                app_for_filter,
            );
        });
    }

    if quit_when_closed {
        let app_for_close = app.clone();
        window.on_window_event(move |event| {
            if !matches!(event, tauri::WindowEvent::Destroyed) {
                return;
            }
            if let Some(main) = app_for_close.get_window("main") {
                let _ = main.destroy();
            }
        });
    }

    Ok(label)
}

/// A window label unique to the whole URL, not just its host.
///
/// Tauri labels take a restricted character set, so the host is sanitised —
/// which on its own made `a.b.com` and `a-b.com` the same label, so the
/// second site would silently focus the first one's window. The hash keeps
/// them apart; the readable host stays for anything reading labels.
fn label_for(url: &tauri::Url) -> String {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    url.as_str().hash(&mut hasher);
    let readable: String = host_of(url)
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    format!("{LABEL_PREFIX}{readable}-{:x}", hasher.finish())
}

/// A desktop shortcut for `url`, wearing the site's icon when one can be
/// had. Async only because fetching that icon is — the shortcut itself is
/// written the moment the picture is in hand, or ten seconds later without
/// it if the site never answers.
pub async fn create_shortcut_with_icon(
    app: &AppHandle,
    url: &tauri::Url,
    title: &str,
) -> Result<std::path::PathBuf, String> {
    let icon = fetch_site_icon(app, url, &label_for(url)).await;
    if icon.is_none() {
        log::info!(
            "no usable icon for {}; the shortcut keeps Drift's",
            crate::url_policy::normalize_host(url.as_str())
        );
    }
    create_desktop_shortcut(url, title, icon)
}

/// Puts a shortcut to `url` on the desktop, so the site can be started
/// without the browser being open first.
///
/// A real `.lnk` written through the shell's own `IShellLink`, rather than a
/// `.url` internet shortcut: a `.url` is handed to whatever the default
/// browser happens to be, which is precisely not what "open this site as an
/// app in Drift" means. The shortcut points at this executable with
/// `--app=<url>`, which `launch_url` reads on the next start.
///
/// Returns the path it wrote, for the message the UI shows.
#[cfg(windows)]
pub fn create_desktop_shortcut(
    url: &tauri::Url,
    title: &str,
    icon: Option<PathBuf>,
) -> Result<std::path::PathBuf, String> {
    use windows::core::{Interface, HSTRING, PCWSTR};
    use windows::Win32::System::Com::{CoCreateInstance, IPersistFile, CLSCTX_INPROC_SERVER};
    use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};

    let exe = std::env::current_exe().map_err(|e| format!("Couldn’t find Drift itself: {e}"))?;
    let desktop = dirs_desktop().ok_or("Couldn’t find the Desktop folder")?;
    // The title is the page's own, so it must not decide to replace a shortcut
    // that is already on the desktop: a site called "Google Chrome" would
    // otherwise overwrite the real one. Numbered instead, as downloads are.
    let base_name = safe_file_name(title);
    let mut path = desktop.join(format!("{base_name}.lnk"));
    let mut n = 1u32;
    while path.exists() && n < 1000 {
        path = desktop.join(format!("{base_name} ({n}).lnk"));
        n += 1;
    }

    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)
            .map_err(|e| format!("Couldn’t create the shortcut: {e}"))?;

        link.SetPath(&HSTRING::from(exe.as_os_str()))
            .map_err(|e| format!("Couldn’t point the shortcut at Drift: {e}"))?;
        link.SetArguments(&HSTRING::from(format!("{LAUNCH_FLAG}{url}")))
            .map_err(|e| format!("Couldn’t set the shortcut's arguments: {e}"))?;
        link.SetDescription(&HSTRING::from(format!(
            "{title} – opened as an app in Drift"
        )))
        .map_err(|e| format!("Couldn’t describe the shortcut: {e}"))?;
        let icon_path = icon.as_deref().unwrap_or(exe.as_path());
        let _ = link.SetIconLocation(&HSTRING::from(icon_path.as_os_str()), 0);
        if let Some(parent) = exe.parent() {
            let _ = link.SetWorkingDirectory(&HSTRING::from(parent.as_os_str()));
        }

        let file: IPersistFile = link
            .cast()
            .map_err(|e| format!("Couldn’t save the shortcut: {e}"))?;
        file.Save(PCWSTR(HSTRING::from(path.as_os_str()).as_ptr()), true)
            .map_err(|e| format!("Couldn’t write the shortcut to the desktop: {e}"))?;
    }

    Ok(path)
}

#[cfg(not(windows))]
pub fn create_desktop_shortcut(
    _url: &tauri::Url,
    _title: &str,
    _icon: Option<PathBuf>,
) -> Result<std::path::PathBuf, String> {
    Err("Desktop shortcuts are only implemented on Windows.".into())
}

/// The user's Desktop, from the environment rather than a hardcoded
/// `%USERPROFILE%\Desktop` — the folder is relocatable, and on a machine
/// with OneDrive it usually has been.
#[cfg(windows)]
fn dirs_desktop() -> Option<std::path::PathBuf> {
    use windows::Win32::UI::Shell::{FOLDERID_Desktop, SHGetKnownFolderPath, KF_FLAG_DEFAULT};
    unsafe {
        let raw = SHGetKnownFolderPath(&FOLDERID_Desktop, KF_FLAG_DEFAULT, None).ok()?;
        let path = raw.to_string().ok().map(std::path::PathBuf::from);
        windows::Win32::System::Com::CoTaskMemFree(Some(raw.0 as *const _));
        path
    }
}

/// Everything Windows refuses in a file name, plus the length cap — a site
/// title can be a whole sentence, and `Save` fails outright on a name the
/// shell won't take.
pub(crate) fn safe_file_name(title: &str) -> String {
    let cleaned: String = title
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '-',
            c if (c as u32) < 0x20 => '-',
            c => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches('.');
    let capped: String = trimmed.chars().take(64).collect();
    if capped.is_empty() {
        return "Site".to_string();
    }
    // `CON.lnk` is still the console device to Windows: the name before the
    // first dot decides, whatever the extension.
    const DEVICES: &[&str] = &[
        "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9",
        "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
    ];
    let stem = capped.split('.').next().unwrap_or("").trim_end().to_ascii_lowercase();
    if DEVICES.contains(&stem.as_str()) {
        match capped.split_once('.') {
            Some((base, rest)) => format!("{} (site).{rest}", base.trim_end()),
            None => format!("{capped} (site)"),
        }
    } else {
        capped
    }
}

/// Fetches the site's own icon and writes it as an `.ico` beside the profile,
/// so the shortcut and its taskbar button wear the site's face rather than
/// Drift's.
///
/// # Why not simply `/favicon.ico`
///
/// Because that file is usually 16 or 32 pixels square, and Windows draws a
/// desktop shortcut at 48 and its large-icon view at 256 — so the result was
/// a soft, smeared version of a tiny picture. Sites that care about looking
/// right on a phone home screen publish something much bigger under one of a
/// handful of conventional names, and those are tried first, largest first.
/// Whatever comes back is measured rather than trusted by its name: a file
/// called `apple-touch-icon.png` is only worth having if it really is large.
///
/// # Why an ICO wrapper
///
/// A `.lnk` icon must be an `.ico` on disk: the shell reads it itself, long
/// after this browser has exited, and cannot be handed a PNG. An ICO may
/// *contain* a PNG, though, so the bytes are wrapped in the 22-byte
/// directory the format needs instead of being decoded and re-encoded, which
/// would mean an image library for no gain.
///
/// Best-effort throughout: no reachable icon, an answer that is neither PNG
/// nor ICO, or an unwritable profile folder all end as `None`, and the
/// shortcut keeps Drift's icon — at least honest about what will open.
async fn fetch_site_icon(app: &AppHandle, url: &tauri::Url, label: &str) -> Option<PathBuf> {
    let dir = app
        .try_state::<crate::profiles::storage::ProfileDataDir>()?
        .0
        .join("site-app-icons");

    let client = reqwest::Client::builder()
        .user_agent(crate::user_agent::download_user_agent())
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .ok()?;

    // Generous for a favicon/apple-touch-icon (which are typically a few KB
    // to a few hundred KB) while still ruling out a multi-gigabyte response.
    const MAX_ICON_BYTES: usize = 4 * 1024 * 1024;

    let mut best: Option<(u32, Vec<u8>)> = None;
    let consider = |bytes: &[u8], best: &mut Option<(u32, Vec<u8>)>| -> u32 {
        match icon_size(bytes) {
            Some(size) => {
                if best.as_ref().is_none_or(|(have, _)| size > *have) {
                    *best = Some((size, bytes.to_vec()));
                }
                size
            }
            None => 0,
        }
    };

    for icon_url in declared_icons(&client, url).await {
        let Ok(response) = client.get(icon_url.clone()).send().await else {
            continue;
        };
        if !response.status().is_success() {
            continue;
        }
        let Some(bytes) = capped_bytes(response, MAX_ICON_BYTES).await else {
            continue;
        };
        if consider(&bytes, &mut best) >= 128 {
            break;
        }
    }

    const CANDIDATES: &[&str] = &[
        "/apple-touch-icon.png",
        "/apple-touch-icon-precomposed.png",
        "/android-chrome-192x192.png",
        "/icon-192x192.png",
        "/favicon-196x196.png",
        "/favicon-192x192.png",
        "/favicon.png",
        "/favicon.ico",
    ];
    if best.as_ref().is_none_or(|(size, _)| *size < 128) {
        for candidate in CANDIDATES {
            let Ok(icon_url) = url.join(candidate) else {
                continue;
            };
            let Ok(response) = client.get(icon_url).send().await else {
                continue;
            };
            if !response.status().is_success() {
                continue;
            }
            let Some(bytes) = capped_bytes(response, MAX_ICON_BYTES).await else {
                continue;
            };
            if consider(&bytes, &mut best) >= 128 {
                break;
            }
        }
    }

    let (size, bytes) = best?;
    let file = ico_bytes(&bytes)?;

    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    std::hash::Hash::hash(&file, &mut hasher);
    let path = dir.join(format!(
        "{label}-{:x}.ico",
        std::hash::Hasher::finish(&hasher)
    ));
    std::fs::create_dir_all(&dir).ok()?;
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let stale =
                name.to_string_lossy().starts_with(&format!("{label}-")) && entry.path() != path;
            if stale {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    std::fs::write(&path, file).ok()?;
    log::info!(
        "site icon for {}: {size}px -> {}",
        crate::url_policy::normalize_host(url.as_str()),
        path.display()
    );
    Some(path)
}

/// The icons a page declares in its own `<head>`, largest first.
///
/// The document is read rather than the site's paths guessed, because the
/// two are not the same thing: a site is free to serve its icons from any
/// URL it likes (a hashed asset path, a CDN) and say so in a `<link>`, and
/// most large sites do exactly that.
///
/// Parsed by hand rather than with an HTML crate: what is needed is three
/// attributes off one kind of tag, the input is only ever read for those,
/// and a mis-parse costs a fallback to the paths below, not a wrong result.
async fn declared_icons(client: &reqwest::Client, url: &tauri::Url) -> Vec<tauri::Url> {
    const MAX_HTML: usize = 256 * 1024;
    let Ok(response) = client.get(url.clone()).send().await else {
        return Vec::new();
    };
    if !response.status().is_success() {
        return Vec::new();
    }
    let Some(bytes) = capped_bytes(response, MAX_HTML).await else {
        return Vec::new();
    };
    let html = String::from_utf8_lossy(&bytes);

    let mut found: Vec<(u32, tauri::Url)> = Vec::new();
    let lower = html.to_ascii_lowercase();
    let mut at = 0usize;
    while let Some(start) = lower[at..].find("<link").map(|i| at + i) {
        let end = lower[start..]
            .find('>')
            .map(|i| start + i)
            .unwrap_or(lower.len());
        let tag = &html[start..end];
        at = end.max(start + 5);

        let rel = attribute(tag, "rel")
            .unwrap_or_default()
            .to_ascii_lowercase();
        if !rel.contains("icon") {
            continue;
        }
        let Some(href) = attribute(tag, "href") else {
            continue;
        };
        let Ok(icon_url) = url.join(href.trim()) else {
            continue;
        };
        let size = attribute(tag, "sizes")
            .and_then(|s| {
                s.split(['x', 'X'])
                    .next()
                    .and_then(|n| n.trim().parse::<u32>().ok())
            })
            .unwrap_or(if rel.contains("apple-touch") { 180 } else { 1 });
        found.push((size, icon_url));
    }

    found.sort_by_key(|(size, _)| std::cmp::Reverse(*size));
    found.dedup_by(|a, b| a.1 == b.1);
    found.into_iter().map(|(_, url)| url).collect()
}

/// One attribute's value out of a tag, quoted or not.
fn attribute<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let lower = tag.to_ascii_lowercase();
    let mut at = 0usize;
    while let Some(found) = lower[at..].find(name).map(|i| at + i) {
        at = found + name.len();
        let before_ok = found == 0
            || lower[..found]
                .chars()
                .next_back()
                .is_some_and(|c| c.is_whitespace());
        let rest = lower[at..].trim_start();
        if !before_ok || !rest.starts_with('=') {
            continue;
        }
        let value_at = at + (lower[at..].len() - rest.len()) + 1;
        let value = tag[value_at..].trim_start();
        let offset = value_at + (tag[value_at..].len() - value.len());
        return match value.chars().next()? {
            quote @ ('"' | '\'') => {
                let inner = &tag[offset + 1..];
                inner.find(quote).map(|end| &inner[..end])
            }
            _ => {
                let end = value
                    .find(|c: char| c.is_whitespace())
                    .unwrap_or(value.len());
                Some(&tag[offset..offset + end])
            }
        };
    }
    None
}

/// The width of an icon, whether it arrives as a PNG or as an ICO. `None`
/// when the bytes are neither.
///
/// For an ICO it is the largest image in the directory, since that is the
/// one Windows will pick for a big view — and the only one that decides
/// whether this file is worth preferring over another candidate.
fn icon_size(bytes: &[u8]) -> Option<u32> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        let width = u32::from_be_bytes(bytes.get(16..20)?.try_into().ok()?);
        return (width > 0).then_some(width);
    }
    if bytes.len() > 6 && bytes[0..4] == [0x00, 0x00, 0x01, 0x00] {
        let count = u16::from_le_bytes(bytes.get(4..6)?.try_into().ok()?);
        let mut largest = 0u32;
        for i in 0..count as usize {
            let width = *bytes.get(6 + i * 16)?;
            let width = if width == 0 { 256 } else { width as u32 };
            largest = largest.max(width);
        }
        return (largest > 0).then_some(largest);
    }
    None
}

/// `bytes` as the contents of an `.ico` file, or `None` when they are neither
/// an ICO nor a PNG.
fn ico_bytes(bytes: &[u8]) -> Option<Vec<u8>> {
    if bytes.len() > 6 && bytes[0..4] == [0x00, 0x00, 0x01, 0x00] {
        return Some(bytes.to_vec());
    }
    if !bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return None;
    }
    let (width, height) = (
        u32::from_be_bytes(bytes.get(16..20)?.try_into().ok()?),
        u32::from_be_bytes(bytes.get(20..24)?.try_into().ok()?),
    );
    if width > 256 || height > 256 || width == 0 || height == 0 {
        return None;
    }

    let mut file = Vec::with_capacity(bytes.len() + 22);
    file.extend_from_slice(&[0x00, 0x00, 0x01, 0x00, 0x01, 0x00]);
    file.push(if width == 256 { 0 } else { width as u8 });
    file.push(if height == 256 { 0 } else { height as u8 });
    file.push(0);
    file.push(0);
    file.extend_from_slice(&1u16.to_le_bytes());
    file.extend_from_slice(&32u16.to_le_bytes());
    file.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
    file.extend_from_slice(&22u32.to_le_bytes());
    file.extend_from_slice(bytes);
    Some(file)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The large icon on a real site is usually declared, not guessable:
    /// YouTube serves 404 for every conventional path and publishes a 144px
    /// one through a `<link>`.
    #[test]
    fn a_title_that_is_a_windows_device_name_still_makes_a_usable_file_name() {
        for title in ["CON", "nul", "Com1.", "lpt9.txt", "aux "] {
            let name = safe_file_name(title);
            let stem = name.split('.').next().unwrap().trim_end().to_ascii_lowercase();
            assert!(!["con", "nul", "com1", "lpt9", "aux"].contains(&stem.as_str()), "{title:?} -> {name:?}");
        }
        assert_eq!(safe_file_name("Console"), "Console");
    }

    #[test]
    fn declared_icons_are_read_largest_first() {
        let base = tauri::Url::parse("https://www.youtube.com/watch?v=x").unwrap();
        let html = r#"
            <html><head>
            <link rel="shortcut icon" href="/favicon.ico" sizes="16x16">
            <link rel="icon" href="/s/desktop/abc/img/favicon_144x144.png" sizes="144x144">
            <link rel='apple-touch-icon' href='/touch.png'>
            <link rel="stylesheet" href="/not-an-icon.css">
            </head></html>"#;

        let mut found: Vec<(u32, String)> = Vec::new();
        let lower = html.to_ascii_lowercase();
        let mut at = 0usize;
        while let Some(start) = lower[at..].find("<link").map(|i| at + i) {
            let end = lower[start..]
                .find('>')
                .map(|i| start + i)
                .unwrap_or(lower.len());
            let tag = &html[start..end];
            at = end.max(start + 5);
            let rel = attribute(tag, "rel")
                .unwrap_or_default()
                .to_ascii_lowercase();
            if !rel.contains("icon") {
                continue;
            }
            let href = attribute(tag, "href").unwrap();
            let size = attribute(tag, "sizes")
                .and_then(|s| {
                    s.split(['x', 'X'])
                        .next()
                        .and_then(|n| n.trim().parse::<u32>().ok())
                })
                .unwrap_or(if rel.contains("apple-touch") { 180 } else { 1 });
            found.push((size, base.join(href).unwrap().to_string()));
        }
        found.sort_by_key(|(size, _)| std::cmp::Reverse(*size));

        assert_eq!(
            found.len(),
            3,
            "the stylesheet must not be taken for an icon"
        );
        assert_eq!(found[0].0, 180, "the apple-touch-icon's conventional size");
        assert!(found[0].1.ends_with("/touch.png"));
        assert_eq!(found[1].0, 144);
        assert!(
            found[1].1.ends_with("/img/favicon_144x144.png"),
            "{}",
            found[1].1
        );
        assert_eq!(found[2].0, 16, "the tiny one sorts last");
    }

    /// `rel` also appears inside `data-rel`, and values arrive in either
    /// kind of quote or none at all.
    #[test]
    fn attributes_are_read_off_the_tag_they_belong_to() {
        assert_eq!(
            attribute(r#"<link rel="icon" href="/a.png">"#, "href"),
            Some("/a.png")
        );
        assert_eq!(
            attribute("<link rel='icon' href='/b.png'>", "rel"),
            Some("icon")
        );
        assert_eq!(
            attribute("<link rel=icon href=/c.png >", "href"),
            Some("/c.png")
        );
        assert_eq!(
            attribute(
                r#"<link data-rel="x" rel="apple-touch-icon" href="/d.png">"#,
                "rel"
            ),
            Some("apple-touch-icon"),
        );
        assert_eq!(attribute(r#"<link rel="icon">"#, "sizes"), None);
    }

    /// Candidates are chosen by measured size, not by filename — a name
    /// like `apple-touch-icon.png` is a convention, not a guarantee.
    #[test]
    fn an_icon_reports_the_size_windows_will_draw() {
        let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        png.extend_from_slice(&[0, 0, 0, 13, b'I', b'H', b'D', b'R']);
        png.extend_from_slice(&180u32.to_be_bytes());
        png.extend_from_slice(&180u32.to_be_bytes());
        png.extend_from_slice(&[0; 8]);
        assert_eq!(icon_size(&png), Some(180));

        let mut ico = vec![0x00, 0x00, 0x01, 0x00, 0x02, 0x00];
        ico.extend_from_slice(&[16, 16]);
        ico.extend_from_slice(&[0; 14]);
        ico.extend_from_slice(&[48, 48]);
        ico.extend_from_slice(&[0; 14]);
        assert_eq!(icon_size(&ico), Some(48));

        let mut big = vec![0x00, 0x00, 0x01, 0x00, 0x01, 0x00];
        big.extend_from_slice(&[0, 0]);
        big.extend_from_slice(&[0; 14]);
        assert_eq!(icon_size(&big), Some(256));

        assert_eq!(icon_size(b"<!doctype html>"), None);
    }

    /// The shell reads this file itself, so a PNG has to arrive as a valid
    /// ICO rather than a PNG with a different extension.
    #[test]
    fn a_png_is_wrapped_in_an_ico_directory() {
        let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        png.extend_from_slice(&[0, 0, 0, 13, b'I', b'H', b'D', b'R']);
        png.extend_from_slice(&16u32.to_be_bytes());
        png.extend_from_slice(&16u32.to_be_bytes());
        png.extend_from_slice(&[0; 8]);

        let ico = ico_bytes(&png).expect("a PNG is wrappable");
        assert_eq!(&ico[0..6], &[0x00, 0x00, 0x01, 0x00, 0x01, 0x00]);
        assert_eq!(ico[6], 16, "width");
        assert_eq!(ico[7], 16, "height");
        assert_eq!(
            u32::from_le_bytes(ico[14..18].try_into().unwrap()) as usize,
            png.len(),
            "the entry must describe the whole payload"
        );
        assert_eq!(u32::from_le_bytes(ico[18..22].try_into().unwrap()), 22);
        assert_eq!(&ico[22..], &png[..], "the PNG travels unchanged");
    }

    /// An ICO is already what the shell wants, and anything else is not
    /// something to hand it under a name that says it is.
    #[test]
    fn an_ico_passes_through_and_other_bytes_are_refused() {
        let ico = vec![0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x10];
        assert_eq!(ico_bytes(&ico).as_deref(), Some(ico.as_slice()));
        assert!(ico_bytes(b"<!doctype html>").is_none());
        assert!(ico_bytes(b"GIF89a").is_none());
        assert!(ico_bytes(&[]).is_none());
    }

    /// A title becomes a file name, and Windows refuses most of what a site
    /// is happy to call itself.
    #[test]
    fn a_shortcut_name_drops_what_the_shell_refuses() {
        assert_eq!(safe_file_name("Figma: files/boards"), "Figma- files-boards");
        assert_eq!(safe_file_name("  spaced  "), "spaced");
        assert_eq!(safe_file_name("dots..."), "dots");
        assert_eq!(safe_file_name(""), "Site");
        assert_eq!(safe_file_name("*?<>|").len(), 5);
        assert!(safe_file_name(&"x".repeat(200)).chars().count() <= 64);
    }

    /// Sanitising the host alone mapped these two onto one label, so the
    /// second site would have focused the first one's window instead of
    /// opening at all.
    #[test]
    fn two_sites_that_sanitise_alike_get_different_labels() {
        let label = |raw: &str| label_for(&tauri::Url::parse(raw).unwrap());
        assert_ne!(label("https://a.b.com/"), label("https://a-b.com/"));
        assert_eq!(label("https://a.b.com/"), label("https://a.b.com/"));
        assert!(label("https://a.b.com/").starts_with("site-app-a-b-com-"));
    }

    #[test]
    fn an_app_window_keeps_its_own_subdomains() {
        let url = |s: &str| tauri::Url::parse(s).unwrap();
        assert!(same_site(&url("https://consent.youtube.com/x"), &url("https://www.youtube.com/")));
        assert!(same_site(&url("https://m.vk.com/"), &url("https://vk.com/")));
        assert!(!same_site(&url("https://accounts.google.com/"), &url("https://www.youtube.com/")));
        assert!(!same_site(&url("https://evil.github.io/"), &url("https://good.github.io/")));
        assert!(same_site(&url("http://127.0.0.1:8080/a"), &url("http://127.0.0.1:8080/")));
    }

    #[test]
    fn a_title_is_the_site_without_its_www() {
        let title = |raw: &str| title_for(&tauri::Url::parse(raw).unwrap());
        assert_eq!(title("https://www.figma.com/files"), "figma.com");
        assert_eq!(title("https://music.yandex.ru/"), "music.yandex.ru");
        assert_eq!(title("https://EXAMPLE.com/"), "example.com");
    }
}
