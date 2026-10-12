//! Drift's own "this page didn't load" screen, shown in place of the
//! engine's built-in one.
//!
//! Without this, a failed navigation (DNS failure, refused connection, dead
//! host, bad certificate) lands on the error page the underlying engine
//! ships — which carries another vendor's wording, iconography and support
//! links, and is the single most visible place the host engine leaks
//! through into what is otherwise entirely Drift's UI.
//!
//! Mechanism: `NavigationCompleted` fires with `IsSuccess = false` and a
//! `WebErrorStatus` *after* the engine has already put its own error
//! document on screen, so this replaces it with `NavigateToString`. That is
//! the only hook available — there is no "don't render your error page" flag
//! — so on a slow failure the built-in page can flash for a frame before
//! this takes over.
//!
//! `NavigateToString` documents have no URL of their own (the webview's
//! source becomes `about:blank`), which is why the failed URL is parked in
//! `BrowserState::error_urls` for the tab: the address bar keeps showing
//! what the user asked for, the Reload button retries *that* rather than
//! reloading a blank document (see `commands::navigation::reload`), and the
//! URL/title handlers in `commands::tabs` know to substitute it instead of
//! reporting `about:blank`. The entry is cleared on the next successful
//! navigation in that tab.
//!
//! The page needs no IPC at all: "Try again" is a plain `location.replace`
//! back to the failed URL and "Go back" is `history.back()`. A page served
//! by `NavigateToString` is not on a remote origin, so it would not be
//! covered by `capabilities/page-bridge.json`'s `remote` allowlist anyway.

#[cfg(windows)]
use tauri::{AppHandle, Manager};

/// The paper-plane game on the "no connection" page. A file of its own so its
/// rules can be tested (`src/lib/offlineGame.test.ts`); it must not contain a
/// closing script tag, which would end the page's `<script>` early.
#[cfg(windows)]
const OFFLINE_GAME_JS: &str = include_str!("offline_game.js");

/// Tabs about to be shown one of the pages below. `NavigateToString`
/// arrives at the tab's navigation filter (`commands::tabs`' `on_navigation`)
/// as a `data:` URL on current engines, and that filter refuses `data:` —
/// rightly, for anything a site asks for — so each page this module puts up
/// is let through once, by name.
static DOCUMENT_PERMITS: std::sync::LazyLock<parking_lot::Mutex<std::collections::HashSet<String>>> =
    std::sync::LazyLock::new(Default::default);

fn permit_document(tab_id: &str) {
    DOCUMENT_PERMITS.lock().insert(tab_id.to_string());
}

/// Whether the tab's next `data:` navigation is one of this module's pages.
/// One use per page.
pub fn take_document_permit(tab_id: &str) -> bool {
    DOCUMENT_PERMITS.lock().remove(tab_id)
}

/// Human wording for the failure, chosen from the engine's error status.
/// Deliberately plain-language and free of error-code jargon; the raw status
/// name is shown in small print underneath for anyone who wants it.
#[cfg(windows)]
fn describe(status: i32) -> (&'static str, &'static str, &'static str) {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;

    let status = COREWEBVIEW2_WEB_ERROR_STATUS(status);
    match status {
        COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED => (
            "This site can't be found",
            "No server answers to that address. Check the spelling, or the site may no longer exist.",
            "Address not found",
        ),
        COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT => (
            "This site can't be reached",
            "The server refused the connection. It may be down, or something on your network is blocking it.",
            "Connection refused",
        ),
        COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE => (
            "This site can't be reached",
            "There was no route to the server at all. It may be down, or the address leads nowhere from your network.",
            "Server unreachable",
        ),
        COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT => (
            "This site took too long to answer",
            "The connection was open but nothing came back in time. The server may be overloaded.",
            "Timed out",
        ),
        COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED => (
            "You appear to be offline",
            "There's no working network connection right now. Check your Wi-Fi or cable and try again.",
            "No connection",
        ),
        COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET => (
            "The connection was interrupted",
            "The server closed the connection before the page finished loading.",
            "Connection reset",
        ),
        COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED => (
            "The connection was cut off",
            "Something stopped the connection partway through – often a firewall, an antivirus or a VPN.",
            "Connection aborted",
        ),
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID => (
            "This site's security certificate isn't valid",
            "Drift couldn't verify that this is the real site, so the connection was stopped before any data was sent.",
            "Certificate not trusted",
        ),
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED => (
            "This site's security certificate has expired",
            "It was only valid until a date that has passed, so Drift can't confirm this is the real site. If your computer's clock is wrong, correct it and try again.",
            "Certificate expired",
        ),
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED => (
            "This site's security certificate was revoked",
            "The authority that issued it has withdrawn it, so it can no longer be trusted. Nothing was sent.",
            "Certificate revoked",
        ),
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT => (
            "This certificate belongs to a different site",
            "The site presented a certificate made out to another address. Someone may be pretending to be it, so the connection was stopped.",
            "Wrong certificate",
        ),
        COREWEBVIEW2_WEB_ERROR_STATUS_CLIENT_CERTIFICATE_CONTAINS_ERRORS => (
            "Your certificate wasn't accepted",
            "The site asked for a personal certificate, and the one offered from this computer has a problem. Check it in Windows' certificate settings.",
            "Client certificate error",
        ),
        COREWEBVIEW2_WEB_ERROR_STATUS_ERROR_HTTP_INVALID_SERVER_RESPONSE => (
            "The site sent a broken response",
            "What came back couldn't be read as a page. This is most likely a fault on the site's side.",
            "Invalid response",
        ),
        COREWEBVIEW2_WEB_ERROR_STATUS_VALID_AUTHENTICATION_CREDENTIALS_REQUIRED => (
            "This site needs you to sign in",
            "It asked for a username and password before it would show the page.",
            "Sign-in required",
        ),
        COREWEBVIEW2_WEB_ERROR_STATUS_UNEXPECTED_ERROR => (
            "Something unexpected went wrong",
            "The page stopped loading for a reason the engine didn't explain. Trying again often works.",
            "Unexpected error",
        ),
        COREWEBVIEW2_WEB_ERROR_STATUS_REDIRECT_FAILED => (
            "This site redirected too many times",
            "The address kept pointing somewhere else without ever arriving. Clearing this site's cookies often fixes it.",
            "Redirect loop",
        ),
        COREWEBVIEW2_WEB_ERROR_STATUS_VALID_PROXY_AUTHENTICATION_REQUIRED => (
            "Your proxy needs a sign-in",
            "The network proxy asked for credentials before letting this request through.",
            "Proxy sign-in required",
        ),
        _ => (
            "This page didn't load",
            "Something went wrong on the way to this site. Trying again often works.",
            "Load failed",
        ),
    }
}

/// Full standalone HTML for the error screen. Self-contained (no external
/// CSS, fonts or images) for the same reason `security::warning_page` is:
/// this stands in for a page that demonstrably could not be fetched, so it
/// can't depend on the network to render.
///
/// Follows the system colour scheme rather than the app theme — the page
/// lives in the content webview, which has no access to the chrome's theme
/// tokens.
#[cfg(windows)]
#[allow(clippy::too_many_arguments)]
fn render(
    url: &str,
    title: &str,
    detail: &str,
    status_label: &str,
    icon: Icon,
    code: &str,
    number: Option<&str>,
    russian: bool,
    best: u32,
    sound: bool,
    sprite: Option<&str>,
) -> String {
    use base64::Engine;
    use crate::ui_text::tr;
    let lang = if russian { "ru" } else { "en" };
    let retry = tr(russian, "Try again");
    let back = tr(russian, "Go back");
    let url_attr = html_escape(url);
    let url_js = js_string(url);
    let code_html = if code.is_empty() { String::new() } else { format!("<div class=\"code\">{}</div>", html_escape(code)) };
    // "Open anyway", for an expired certificate only: the one certificate
    // problem that is as likely to be a site's neglect as an attack. The
    // wording says it is unsafe; the choice lasts for this run of the browser.
    let proceed_html = if is_proceedable_cert(code) {
        format!(
            "<div class=\"proceed\"><button id=\"proceed\" type=\"button\">{}</button></div>",
            html_escape(tr(russian, "Open anyway (unsafe)"))
        )
    } else {
        String::new()
    };
    let number_html = number.map(|n| format!("<div class=\"number\" aria-hidden=\"true\">{}</div>", html_escape(n))).unwrap_or_default();
    // The browser's own mark, carried inside the page: it stands in for a
    // site that could not be reached, so nothing on it may need the network.
    let logo = base64::engine::general_purpose::STANDARD.encode(include_bytes!("../icons/128x128.png"));
    let glyph = icon.svg();
    let alert_glyph = r#"<svg viewBox="0 0 24 24"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/></svg>"#;
    // How bad it is, in a colour that says so on any theme: red where the
    // connection was stopped to protect the person (a bad certificate) or
    // the tab died, amber for everything that is merely "could not reach".
    // Solid fills with text picked for contrast (white on the red ≈ 5.6:1,
    // near-black on the amber ≈ 10:1), so the alert reads for low vision
    // too, not only as a tint.
    let (sev, on_sev) = if icon.is_danger() { ("#c62828", "#ffffff") } else { ("#f5a524", "#1b1e24") };
    // With no network there is nothing to do but wait for it, so the page
    // offers something to do meanwhile: a bird to fly through clouds
    // (`offline_game.js`). Only for a machine that is really offline – a site
    // that is down is not a reason to play – and the page reloads itself when
    // the connection comes back, unless a flight is in progress.
    //
    // What a machine with no network reports is not one error: depending on
    // the adapter and the moment it is "no connection", "connection
    // interrupted", "timed out" or a proxy that does not answer – and
    // Windows still counts a connected adapter with no internet behind it as
    // "online", so asking the system is no way to tell. Those pages always
    // have the game. "Address not found" and "refused" are as likely a typo
    // or a closed port as a lost connection, so they have it only while the
    // system says it is offline (`navigator.onLine`, followed as it changes).
    let (game_css, game_html, game_script) = if icon.offers_game() {
        let always = icon.shows_game_always();
        (
            ".game { margin: 26px auto 0; width: min(520px, calc(100vw - 48px)); }\n  \
             .game.conditional { display: none; }\n  \
             .game.conditional.on { display: block; }\n  \
             .game canvas { display: block; width: 100%; height: auto; aspect-ratio: 520 / 180; border-radius: 16px; \
             background: color-mix(in srgb, var(--card) 72%, transparent); border: 1px solid var(--line); \
             cursor: pointer; touch-action: none; outline: none; }\n  \
             @media (max-height: 760px) { .game, .game.conditional.on { display: none; } }",
            format!(
                "<div class=\"game{}\"><canvas id=\"game\" tabindex=\"-1\" role=\"img\" aria-label=\"{}\" data-hint=\"{}\" data-over=\"{}\" data-best=\"{}\" data-saved-best=\"{}\" data-sound=\"{}\"{}></canvas></div>",
                if always { "" } else { " conditional" },
                html_escape(crate::ui_text::tr(russian, "A small game while you wait: a bird between clouds. Space or a click lifts it.")),
                html_escape(crate::ui_text::tr(russian, "Space or click – take off")),
                html_escape(crate::ui_text::tr(russian, "Crashed – Space or click to fly again")),
                html_escape(crate::ui_text::tr(russian, "Best")),
                best,
                u8::from(sound),
                sprite.map(|s| format!(" data-sprite=\"{}\"", html_escape(s))).unwrap_or_default(),
            ),
            format!(
                "<script>{}\n    window.addEventListener('online', function () {{ if (!window.__driftGamePlaying) setTimeout(retry, 400); }});\n    (function () {{\n      var box = document.querySelector('.game.conditional');\n      if (!box) return;\n      function sync() {{ box.classList.toggle('on', navigator.onLine === false); }}\n      sync();\n      window.addEventListener('offline', sync);\n      window.addEventListener('online', sync);\n    }})();\n  </script>",
                OFFLINE_GAME_JS
            ),
        )
    } else {
        ("", String::new(), String::new())
    };
    // Drift's own colours and type (see `page_theme`), so a failed page looks
    // like part of the browser rather than a page of its own.
    let base = crate::page_theme::base_css();
    format!(
        r##"<!doctype html>
<html lang="{lang}">
<head>
<meta charset="utf-8">
<meta name="color-scheme" content="light dark">
<title>{title}</title>
<style>
  {base}
  :root {{ --sev: {sev}; --on-sev: {on_sev}; }}
  body {{
    flex-direction: column; overflow: hidden;
    background:
      radial-gradient(46rem 26rem at 50% -4%, color-mix(in srgb, var(--sev) 24%, transparent), transparent 72%),
      radial-gradient(34rem 26rem at 50% 104%, color-mix(in srgb, var(--sev) 9%, transparent), transparent 70%),
      var(--bg);
  }}
  /* A band along the top edge in the alert colour: the first thing seen,
     before any of the words. */
  body::before {{
    content: ""; position: fixed; top: 0; left: 0; right: 0; height: 4px; background: var(--sev);
  }}
  main {{
    width: min(520px, calc(100vw - 48px)); text-align: center;
    animation: rise .32s cubic-bezier(.16, 1, .3, 1) both;
  }}
  .mark {{ position: relative; width: 92px; height: 92px; margin: 0 auto 28px; }}
  .mark::before {{
    content: ""; position: absolute; inset: -28px; border-radius: 50%; z-index: -1;
    background: radial-gradient(closest-side, color-mix(in srgb, var(--sev) 38%, transparent), transparent);
    filter: blur(10px); animation: breathe 3.2s ease-in-out infinite;
  }}
  /* The mark dimmed – something is not working – under a badge in full
     colour that says what. */
  .logo {{
    width: 92px; height: 92px; border-radius: 24px; display: block;
    box-shadow: 0 14px 34px rgba(0, 0, 0, .28), 0 0 0 1px color-mix(in srgb, var(--fg) 10%, transparent);
    filter: grayscale(.55) brightness(.82);
  }}
  .badge {{
    position: absolute; right: -14px; bottom: -14px; width: 48px; height: 48px;
    display: grid; place-items: center; border-radius: 50%;
    background: var(--sev); color: var(--on-sev);
    box-shadow: 0 0 0 4px var(--bg), 0 8px 22px color-mix(in srgb, var(--sev) 55%, transparent);
  }}
  .badge svg {{ width: 26px; height: 26px; fill: none; stroke: currentColor; stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round; }}
  .chip {{
    display: inline-flex; align-items: center; gap: 7px; margin: 0 0 16px; padding: 6px 14px 6px 11px;
    border-radius: 999px; font-size: 13px; font-weight: 700; letter-spacing: .01em;
    background: var(--sev); color: var(--on-sev);
  }}
  .chip svg {{ width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2.6; stroke-linecap: round; stroke-linejoin: round; }}
  h1 {{ font-size: 26px; line-height: 1.25; margin: 0 0 12px; letter-spacing: -.01em; color: var(--fg); }}
  p {{ font-size: 15px; margin: 0 auto 22px; max-width: 460px; color: color-mix(in srgb, var(--fg) 86%, var(--bg)); }}
  .number {{
    margin: -6px 0 4px; font-size: 76px; line-height: 1; font-weight: 800; letter-spacing: -.03em;
    color: var(--sev); font-variant-numeric: tabular-nums;
    text-shadow: 0 10px 34px color-mix(in srgb, var(--sev) 45%, transparent);
  }}
  .code {{
    margin: -14px 0 26px; font-family: "IBM Plex Mono", "Cascadia Code", Consolas, monospace;
    font-size: 12px; letter-spacing: .02em; color: color-mix(in srgb, var(--fg) 62%, var(--bg));
  }}
  .url {{
    display: inline-block; max-width: 100%; box-sizing: border-box; margin: 0 0 26px; text-align: left;
    color: color-mix(in srgb, var(--fg) 80%, var(--bg));
    border: 1px solid color-mix(in srgb, var(--sev) 45%, transparent);
  }}
  .actions {{ justify-content: center; }}
  .proceed {{ margin-top: 18px; }}
  .proceed button {{
    background: none; border: 0; padding: 4px 8px; cursor: pointer; font: inherit; font-size: 13px;
    color: color-mix(in srgb, var(--fg) 62%, var(--bg)); text-decoration: underline;
  }}
  .proceed button:hover {{ color: var(--fg); }}
  .actions button {{ flex: 0 0 auto; min-width: 150px; height: 40px; }}
  .foot {{
    position: fixed; bottom: 22px; left: 0; right: 0;
    display: flex; align-items: center; justify-content: center; gap: 8px;
    font-size: 12px; font-weight: 600; letter-spacing: .04em; color: var(--muted); opacity: .8;
  }}
  .foot img {{ width: 16px; height: 16px; border-radius: 4px; }}
  @keyframes breathe {{ 50% {{ opacity: .55; transform: scale(.94); }} }}
  @media (prefers-reduced-motion: reduce) {{ main, .mark::before {{ animation: none; }} }}
  @media (max-height: 520px) {{ .foot {{ display: none; }} }}
  {game_css}
</style>
</head>
<body>
  <main role="alert">
    <div class="mark">
      <img class="logo" alt="" src="data:image/png;base64,{logo}">
      <span class="badge" aria-hidden="true">{glyph}</span>
    </div>
    {number_html}
    <div class="chip"><span aria-hidden="true">{alert_glyph}</span>{status_label}</div>
    <h1>{title}</h1>
    <p>{detail}</p>
    <span class="url">{url_attr}</span>
    {code_html}
    <div class="actions">
      <button class="primary" id="retry" autofocus>{retry}</button>
      <button id="back">{back}</button>
    </div>
    {proceed_html}
    {game_html}
  </main>
  <div class="foot"><img alt="" src="data:image/png;base64,{logo}">Drift</div>
  <script>
    // Written into the failed document, this page's own address is the
    // failed one, and reloading it is the retry; served on its own, it is
    // not, and the address is opened again instead.
    function retry() {{
      if (location.protocol === 'chrome-error:' || location.href === {url_js}) location.reload();
      else location.replace({url_js});
    }}
    document.getElementById('retry').addEventListener('click', retry);
    document.getElementById('back').addEventListener('click', function () {{
      if (history.length > 1) history.back();
    }});
    var proceed = document.getElementById('proceed');
    if (proceed) proceed.addEventListener('click', function () {{
      location.href = 'https://{PROCEED_HOST}/?u=' + encodeURIComponent({url_js});
    }});
    document.addEventListener('keydown', function (e) {{
      if (e.key === 'Enter' && document.activeElement && document.activeElement.id !== 'back') retry();
    }});
  </script>
  {game_script}
</body>
</html>"##
    )
}

/// The small picture on the corner of the browser's mark, saying what
/// kind of trouble this is at a glance.
#[cfg(windows)]
#[derive(Clone, Copy)]
enum Icon {
    NotFound,
    Offline,
    Refused,
    Timeout,
    Interrupted,
    Certificate,
    Redirects,
    Proxy,
    Crashed,
    Generic,
}

#[cfg(windows)]
impl Icon {
    fn for_status(status: i32) -> Self {
        use webview2_com::Microsoft::Web::WebView2::Win32::*;
        match COREWEBVIEW2_WEB_ERROR_STATUS(status) {
            COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED => Icon::NotFound,
            COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED => Icon::Offline,
            COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE | COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT => Icon::Refused,
            COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT => Icon::Timeout,
            COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED | COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET => Icon::Interrupted,
            COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED
            | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID
            | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED
            | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT
            | COREWEBVIEW2_WEB_ERROR_STATUS_CLIENT_CERTIFICATE_CONTAINS_ERRORS => Icon::Certificate,
            COREWEBVIEW2_WEB_ERROR_STATUS_REDIRECT_FAILED => Icon::Redirects,
            COREWEBVIEW2_WEB_ERROR_STATUS_VALID_PROXY_AUTHENTICATION_REQUIRED
            | COREWEBVIEW2_WEB_ERROR_STATUS_VALID_AUTHENTICATION_CREDENTIALS_REQUIRED => Icon::Proxy,
            _ => Icon::Generic,
        }
    }

    /// Stopped to protect the person, or the tab itself died — as opposed
    /// to a site that simply could not be reached.
    fn is_danger(self) -> bool {
        matches!(self, Icon::Certificate | Icon::Crashed)
    }

    /// Failures about the connection itself, where the game is always shown: a
    /// connected adapter with no internet behind it still counts as online, so
    /// the system's own word cannot decide.
    fn shows_game_always(self) -> bool {
        matches!(self, Icon::Offline | Icon::Interrupted | Icon::Timeout | Icon::Proxy)
    }

    /// A failed connection, which on a machine with no network can show up as
    /// any of these: the game is on their pages (always, or while the system
    /// says it is offline – see `render`).
    fn offers_game(self) -> bool {
        matches!(
            self,
            Icon::Offline | Icon::NotFound | Icon::Refused | Icon::Timeout | Icon::Interrupted | Icon::Proxy | Icon::Generic
        )
    }

    fn svg(self) -> &'static str {
        match self {
            Icon::NotFound => r#"<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3M8.5 8.5l5 5M13.5 8.5l-5 5"/></svg>"#,
            Icon::Offline => r#"<svg viewBox="0 0 24 24"><path d="M12 20h.01M8.5 16.4a5 5 0 0 1 7 0M5 12.9a10 10 0 0 1 5.2-2.7M19 12.9a10 10 0 0 0-2.3-1.7M2 8.8a15 15 0 0 1 4.2-2.6M22 8.8A15 15 0 0 0 10.7 5M2 2l20 20"/></svg>"#,
            Icon::Refused => r#"<svg viewBox="0 0 24 24"><path d="m19 5 3-3M2 22l3-3M6.3 20.3a2.4 2.4 0 0 0 3.4 0L12 18l-6-6-2.3 2.3a2.4 2.4 0 0 0 0 3.4ZM7.5 13.5 10 11M10.5 16.5 13 14M12 6l6 6 2.3-2.3a2.4 2.4 0 0 0 0-3.4l-2.6-2.6a2.4 2.4 0 0 0-3.4 0Z"/></svg>"#,
            Icon::Timeout => r#"<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>"#,
            Icon::Interrupted => r#"<svg viewBox="0 0 24 24"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg>"#,
            Icon::Certificate => r#"<svg viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M12 8v4M12 16h.01"/></svg>"#,
            Icon::Redirects => r#"<svg viewBox="0 0 24 24"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg>"#,
            Icon::Proxy => r#"<svg viewBox="0 0 24 24"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>"#,
            Icon::Crashed => r#"<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8 16s1.5-2 4-2 4 2 4 2M9 9h.01M15 9h.01"/></svg>"#,
            Icon::Generic => r#"<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/></svg>"#,
        }
    }
}

/// Hooks `NavigationCompleted` on a tab's webview so a failed top-level
/// navigation shows `render`'s page instead of the engine's own.
///
/// Only top-level navigations reach this event (a failing `<iframe>` raises
/// `FrameNavigationCompleted` instead), and an HTTP error *status* — 404,
/// 500 — is a successful navigation as far as this is concerned, so the
/// site's own error page is left alone. Exactly the right split: replace
/// the screen only when there was no page to show at all.
#[cfg(windows)]
pub fn install(
    webview2: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    app: AppHandle,
    tab_id: String,
) {
    use webview2_com::take_pwstr;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_WEB_ERROR_STATUS, COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED,
    };
    use webview2_com::{NavigationCompletedEventHandler, NavigationStartingEventHandler};
    use windows::core::PWSTR;

    use crate::state::browser_state::BrowserState;

    // The engine's own error page never shows: it carries another browser's
    // name, and replacing it after the fact let it flash on screen first. A
    // failed navigation now leaves an empty document for `handle_failure`
    // to put the browser's page over — and if an engine update ever stops
    // that from working, the person sees an empty page, never the engine's own.
    if let Ok(settings) = unsafe { webview2.Settings() } {
        let _ = unsafe { settings.SetIsBuiltInErrorPageEnabled(false) };
    }

    // The address each navigation set out for, by navigation id. Once a
    // navigation has failed, the webview's `Source` is the engine's own
    // error document (`chrome-error://chromewebdata/`), not the address that
    // failed — with only `Source` to go on, every failure looked like a
    // non-web page and the engine's error page was left showing.
    let started: std::sync::Arc<parking_lot::Mutex<std::collections::HashMap<u64, String>>> = Default::default();
    let started_in_handler = started.clone();
    let tab_for_starting = tab_id.clone();
    let app_for_starting = app.clone();
    let starting = NavigationStartingEventHandler::create(Box::new(move |sender, args| {
        let Some(args) = args else { return Ok(()) };
        let mut id = 0u64;
        let mut uri = PWSTR::null();
        if unsafe { args.NavigationId(&mut id) }.is_ok() && unsafe { args.Uri(&mut uri) }.is_ok() {
            let uri = take_pwstr(uri);
            // The address without the parameters that only follow a person
            // around (`Settings::strip_tracking_params`): the navigation is
            // swapped for one to the clean address. Not for a redirect –
            // those belong to a sign-in or a short link that has to run as
            // the site sent it – and never twice, since the clean address has
            // nothing left to strip.
            let mut redirected = windows::core::BOOL(0);
            let is_redirect = unsafe { args.IsRedirected(&mut redirected) }.is_ok() && redirected.as_bool();
            if !is_redirect
                && app_for_starting
                    .state::<crate::settings::storage::SettingsState>()
                    .settings
                    .lock()
                    .strip_tracking_params
            {
                if let Some(clean) = crate::privacy::strip_tracking_params(&uri) {
                    let _ = unsafe { args.SetCancel(true) };
                    if let Some(sender) = sender {
                        log::debug!("tab {tab_for_starting}: opening {clean} without tracking parameters");
                        let _ = unsafe { sender.Navigate(&windows::core::HSTRING::from(clean)) };
                    }
                    return Ok(());
                }
            }
            // "Open anyway" on an expired-certificate page: not a navigation
            // at all, but the button asking for one to the address in `u`.
            if let Some(target) = proceed_target(&tab_for_starting, &uri) {
                let _ = unsafe { args.SetCancel(true) };
                if let Some(sender) = sender {
                    log::info!(
                        "tab {tab_for_starting}: opening {} despite its expired certificate",
                        crate::url_policy::normalize_host(&target)
                    );
                    let _ = unsafe { sender.Navigate(&windows::core::HSTRING::from(target)) };
                }
                return Ok(());
            }
            // A new best score from the game on the error page: not a navigation
            // either, only the page saying a number. Cancelled, so the page stays.
            if let Some(best) = game_best_from(&app_for_starting, &tab_for_starting, &uri) {
                let _ = unsafe { args.SetCancel(true) };
                remember_game_best(&app_for_starting, best);
                return Ok(());
            }
            if let Some(on) = game_sound_from(&app_for_starting, &tab_for_starting, &uri) {
                let _ = unsafe { args.SetCancel(true) };
                remember_game_sound(&app_for_starting, on);
                return Ok(());
            }
            let mut map = started.lock();
            if map.len() > 64 {
                map.clear();
            }
            map.insert(id, uri);
        }
        Ok(())
    }));
    let mut starting_token = 0i64;
    let _ = unsafe { webview2.add_NavigationStarting(&starting, &mut starting_token) };

    // Lets through the hosts the person chose to open despite an expired
    // certificate; every other certificate error keeps its default outcome
    // (the connection is stopped and the failure page above is shown).
    {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_14, COREWEBVIEW2_SERVER_CERTIFICATE_ERROR_ACTION_ALWAYS_ALLOW,
            COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT,
            COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED, COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID,
        };
        use webview2_com::ServerCertificateErrorDetectedEventHandler;
        use windows::core::Interface;
        if let Ok(webview14) = webview2.cast::<ICoreWebView2_14>() {
            let handler = ServerCertificateErrorDetectedEventHandler::create(Box::new(|_sender, args| {
                let Some(args) = args else { return Ok(()) };
                let mut status = COREWEBVIEW2_WEB_ERROR_STATUS::default();
                let mut uri = PWSTR::null();
                if unsafe { args.ErrorStatus(&mut status) }.is_ok() && unsafe { args.RequestUri(&mut uri) }.is_ok() {
                    let uri = take_pwstr(uri);
                    let proceedable = status == COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED
                        || status == COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID
                        || status == COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT;
                    if proceedable && expired_cert_allowed(&uri) {
                        let _ = unsafe { args.SetAction(COREWEBVIEW2_SERVER_CERTIFICATE_ERROR_ACTION_ALWAYS_ALLOW) };
                    }
                }
                Ok(())
            }));
            let mut token = 0i64;
            let _ = unsafe { webview14.add_ServerCertificateErrorDetected(&handler, &mut token) };
        }
    }

    // Whether this handler has run at all — see `replace_early_failure`.
    let completed = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let completed_in_handler = completed.clone();
    let app_for_handler = app.clone();
    let tab_for_handler = tab_id.clone();
    let handler = NavigationCompletedEventHandler::create(Box::new(move |sender, args| {
        let (Some(sender), Some(args)) = (sender, args) else {
            return Ok(());
        };
        let (app, tab_id) = (&app_for_handler, &tab_for_handler);
        completed_in_handler.store(true, std::sync::atomic::Ordering::SeqCst);

        let mut navigation_id = 0u64;
        let _ = unsafe { args.NavigationId(&mut navigation_id) };
        let started_url = started_in_handler.lock().remove(&navigation_id);
        let mut is_success = windows::core::BOOL(0);
        let _ = unsafe { args.IsSuccess(&mut is_success) };
        let mut uri = PWSTR::null();
        let _ = unsafe { sender.Source(&mut uri) };
        let source = take_pwstr(uri);
        // The engine's error document, however the navigation was reported.
        let on_error_document = source.starts_with("chrome-error:");

        if is_success.as_bool() && !on_error_document {
            // This module's own page finishing loading is not the tab
            // getting somewhere: the failed address it stands for is kept.
            if source.starts_with("about:") || source.starts_with("data:") {
                return Ok(());
            }
            // One shot: whatever this navigation did, a guessed https:// is
            // retried at most once, and never for a later navigation.
            app.state::<BrowserState>().http_fallbacks.lock().remove(tab_id);
            forget_dropped_retry(tab_id);
            CERT_PROCEED_OFFERS.lock().remove(tab_id);
            app.state::<BrowserState>()
                .error_urls
                .lock()
                .remove(tab_id);
            if source.starts_with("http://") || source.starts_with("https://") {
                use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2NavigationCompletedEventArgs2;
                use windows::core::Interface;
                let mut code = 0i32;
                if let Ok(args2) = args.cast::<ICoreWebView2NavigationCompletedEventArgs2>() {
                    let _ = unsafe { args2.HttpStatusCode(&mut code) };
                }
                if code >= 400 {
                    replace_empty_http_error(app, tab_id, &sender, &source, code);
                }
            }
            return Ok(());
        }

        let mut status = COREWEBVIEW2_WEB_ERROR_STATUS::default();
        let _ = unsafe { args.WebErrorStatus(&mut status) };
        if status == COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED {
            app.state::<BrowserState>().http_fallbacks.lock().remove(tab_id);
            forget_dropped_retry(tab_id);
            return Ok(());
        }

        // A navigation straight to a file: the download code cancelled the
        // engine's own transfer and is fetching it itself, and the engine
        // reports that cancel as an aborted connection. Not a failure.
        if crate::downloads::native::download_just_started(tab_id) {
            app.state::<BrowserState>().http_fallbacks.lock().remove(tab_id);
            forget_dropped_retry(tab_id);
            return Ok(());
        }

        // The address this navigation set out for wins over `Source`: a
        // navigation that dies before it commits leaves the webview on the
        // page it came from, so `Source` names a page that loaded fine (the
        // New Tab page, say) and the error was shown for it, with the
        // address that actually failed nowhere in sight.
        let url = match started_url {
            Some(started)
                if started.starts_with("http://")
                    || started.starts_with("https://")
                    || started.starts_with("file://") =>
            {
                started
            }
            started => {
                if source.starts_with("http://") || source.starts_with("https://") {
                    source
                } else {
                    started.unwrap_or(source)
                }
            }
        };
        // The host only: the log file stays on disk, and a full address (path,
        // query, a private tab's included) is a record of what was read.
        log::info!(
            "tab {tab_id}: navigation to {} failed (status {})",
            crate::url_policy::normalize_host(&url),
            status.0
        );
        let mut http_status = 0i32;
        if let Ok(args2) = windows::core::Interface::cast::<webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2NavigationCompletedEventArgs2>(&args) {
            let _ = unsafe { args2.HttpStatusCode(&mut http_status) };
        }
        handle_failure(app, tab_id, &sender, &url, status.0, http_status);
        Ok(())
    }));

    let mut token = 0i64;
    let _ = unsafe { webview2.add_NavigationCompleted(&handler, &mut token) };
    replace_early_failure(webview2, app, tab_id, completed);
}

/// Shows the browser's own page for a top-level navigation that failed with
/// `status` — unless it was a typed address worth retrying as a search or
/// over plain HTTP, which happens instead.
#[cfg(windows)]
fn handle_failure(
    app: &AppHandle,
    tab_id: &str,
    sender: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    url: &str,
    status: i32,
    http_status: i32,
) {
    use crate::state::browser_state::BrowserState;
    use windows::core::HSTRING;

    // One shot: whatever this navigation did, a guessed https:// is retried
    // at most once, and never for a later navigation.
    let fallback = app.state::<BrowserState>().http_fallbacks.lock().remove(tab_id);
    if !(url.starts_with("http://") || url.starts_with("https://") || url.starts_with("file://")) {
        log::info!(
            "tab {tab_id}: failed navigation to {} is not a web address; left as it is",
            crate::url_policy::normalize_host(&url)
        );
        return;
    }

    // Typed without a scheme, and no such host exists: `node.js`,
    // `package.json`, `vue.js` look like addresses and are searches.
    // Firefox searches in this case too; the error page only told the
    // person to check a spelling that was never meant as an address.
    if let Some(query) = fallback
        .as_deref()
        .and_then(|attempted| unresolved_typed_query(attempted, url, status))
    {
        let target = search_url_for_tab(app, tab_id, &query);
        log::info!("tab {tab_id}: no host for typed {query:?}, searching instead");
        if unsafe { sender.Navigate(&HSTRING::from(target.as_str())) }.is_ok() {
            return;
        }
    }

    if let Some(target) = fallback
        .as_deref()
        .and_then(|attempted| http_fallback_target(attempted, url, status))
        .filter(|target| !https_only_applies(app, target))
    {
        log::info!(
            "tab {tab_id}: {} failed over HTTPS (status {status}), retrying as {}",
            crate::url_policy::normalize_host(&url),
            crate::url_policy::normalize_host(&target)
        );
        if unsafe { sender.Navigate(&HSTRING::from(target.as_str())) }.is_ok() {
            return;
        }
    }

    // Showing an error page makes the engine report one more "aborted"
    // navigation for the same address. That is the page being replaced, not a
    // connection that dropped, and retrying on it reloaded a page that had just
    // told the person the host does not exist, several times over.
    let already_showing_error = app
        .state::<BrowserState>()
        .error_urls
        .lock()
        .get(tab_id)
        .is_some_and(|shown| shown == url);
    if !already_showing_error {
        if let (Some(delay), Ok(target)) = (next_dropped_retry(tab_id, url, status), tauri::Url::parse(url)) {
            log::info!(
                "tab {tab_id}: connection to {} dropped (status {status}), retrying in {} ms",
                crate::url_policy::normalize_host(&url),
                delay.as_millis()
            );
            // After a pause, from the runtime: the webview is asked to navigate
            // the way the address bar asks it to. Skipped if the person has
            // moved on in the meantime -- going elsewhere clears the retry.
            let (app, tab_id, url) = (app.clone(), tab_id.to_string(), url.to_string());
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(delay).await;
                if !dropped_retry_pending(&tab_id, &url) {
                    return;
                }
                if let Some(webview) = app.get_webview(&crate::state::tab_state::tab_webview_label(&tab_id)) {
                    let _ = webview.navigate(target);
                }
            });
            return;
        }
    }

    show_failure(app, tab_id, sender, url, status, http_status);
}

/// Where the game on the error page sends a new best score. The page has no
/// storage and no bridge, so – like "open anyway" – it asks for an address that
/// goes nowhere, and the navigation handler reads the number off it.
const GAME_BEST_HOST: &str = "drift-game-best.invalid";

/// The highest score taken at its word. A page can ask for the address too, so
/// a number is accepted only from a tab that is showing one of this module's
/// pages (see `game_best_from`) and only up to a sane size.
const GAME_BEST_LIMIT: u32 = 99_999;

/// The score in `https://drift-game-best.invalid/?best=N`, if that is what
/// `uri` is.
fn parse_game_best(uri: &str) -> Option<u32> {
    let parsed = tauri::Url::parse(uri).ok()?;
    if parsed.host_str() != Some(GAME_BEST_HOST) {
        return None;
    }
    let best: u32 = parsed.query_pairs().find(|(key, _)| key == "best")?.1.parse().ok()?;
    Some(best.min(GAME_BEST_LIMIT))
}

/// The score `uri` reports, if it is a report and comes from a tab that is
/// showing an error page. A tab showing a site has no entry in `error_urls`, so
/// a site cannot write the number.
#[cfg(windows)]
fn game_best_from(app: &AppHandle, tab_id: &str, uri: &str) -> Option<u32> {
    let best = parse_game_best(uri)?;
    app.state::<crate::state::browser_state::BrowserState>()
        .error_urls
        .lock()
        .contains_key(tab_id)
        .then_some(best)
}

/// The switch in `https://drift-game-best.invalid/?sound=0|1`, if that is what
/// `uri` is. Same address as the best score: it is the game's one way out.
fn parse_game_sound(uri: &str) -> Option<bool> {
    let parsed = tauri::Url::parse(uri).ok()?;
    if parsed.host_str() != Some(GAME_BEST_HOST) {
        return None;
    }
    match parsed.query_pairs().find(|(key, _)| key == "sound")?.1.as_ref() {
        "1" => Some(true),
        "0" => Some(false),
        _ => None,
    }
}

/// The sound switch `uri` reports, from a tab showing an error page only.
#[cfg(windows)]
fn game_sound_from(app: &AppHandle, tab_id: &str, uri: &str) -> Option<bool> {
    let on = parse_game_sound(uri)?;
    app.state::<crate::state::browser_state::BrowserState>()
        .error_urls
        .lock()
        .contains_key(tab_id)
        .then_some(on)
}

#[cfg(windows)]
fn remember_game_sound(app: &AppHandle, on: bool) {
    let state = app.state::<crate::settings::storage::SettingsState>();
    let mut settings = state.settings.lock();
    if settings.offline_game_sound != on {
        settings.offline_game_sound = on;
        state.save(&settings);
    }
}

/// The person's own bird for the game: `bird.png` in the app's data folder,
/// one frame or two side by side. Only a real, small PNG is used.
#[cfg(windows)]
fn custom_bird(app: &AppHandle) -> Option<String> {
    use base64::Engine;
    let bytes = std::fs::read(app.path().app_data_dir().ok()?.join("bird.png")).ok()?;
    if bytes.len() > 400_000 || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return None;
    }
    Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// Keeps `best` if it beats the one on record.
#[cfg(windows)]
fn remember_game_best(app: &AppHandle, best: u32) {
    let state = app.state::<crate::settings::storage::SettingsState>();
    let mut settings = state.settings.lock();
    if best > settings.offline_game_best {
        settings.offline_game_best = best;
        state.save(&settings);
    }
}

/// The page behind "open anyway" on an expired-certificate error. The page
/// has no IPC (see the module notes), so the button navigates to this
/// otherwise unreachable address and `install`'s navigation handler takes it
/// from there.
#[cfg(windows)]
const PROCEED_HOST: &str = "drift-cert-proceed.invalid";

/// Tabs now showing an expired-certificate page, and the address it is for.
/// The button is honoured only for exactly that pair: a site cannot send its
/// own tab to the proceed address and have it mean anything, because a tab
/// showing a site has no entry here.
#[cfg(windows)]
static CERT_PROCEED_OFFERS: std::sync::LazyLock<
    parking_lot::Mutex<std::collections::HashMap<String, String>>,
> = std::sync::LazyLock::new(Default::default);

/// Hosts the person chose to open despite an expired certificate. For this
/// run of the browser only, and never for any other kind of certificate
/// error — a wrong host name or an unknown authority is not a clock problem.
#[cfg(windows)]
static EXPIRED_CERT_HOSTS: std::sync::LazyLock<parking_lot::Mutex<std::collections::HashSet<String>>> =
    std::sync::LazyLock::new(Default::default);

/// If `uri` is the proceed address and `tab_id` is showing the expired
/// certificate page for the address it names, allows that host and returns
/// the address to open.
#[cfg(windows)]
fn proceed_target(tab_id: &str, uri: &str) -> Option<String> {
    let parsed = tauri::Url::parse(uri).ok()?;
    if parsed.host_str() != Some(PROCEED_HOST) {
        return None;
    }
    let target = parsed.query_pairs().find(|(key, _)| key == "u")?.1.into_owned();
    let mut offers = CERT_PROCEED_OFFERS.lock();
    if offers.get(tab_id).map(String::as_str) != Some(target.as_str()) {
        return None;
    }
    let host = tauri::Url::parse(&target).ok()?.host_str()?.to_ascii_lowercase();
    offers.remove(tab_id);
    EXPIRED_CERT_HOSTS.lock().insert(host);
    Some(target)
}

/// Certificate failures that offer "open anyway", as Chrome's "Advanced"
/// does: expired, unknown authority (self-signed, intercepting proxy) and a
/// name mismatch. A revoked certificate is never offered.
fn is_proceedable_cert(code: &str) -> bool {
    matches!(code, "ERR_CERT_DATE_INVALID" | "ERR_CERT_AUTHORITY_INVALID" | "ERR_CERT_COMMON_NAME_INVALID")
}

/// Whether a certificate error on `uri` was one the person chose to open.
#[cfg(windows)]
fn expired_cert_allowed(uri: &str) -> bool {
    tauri::Url::parse(uri)
        .ok()
        .and_then(|u| u.host_str().map(str::to_ascii_lowercase))
        .is_some_and(|host| EXPIRED_CERT_HOSTS.lock().contains(&host))
}

/// The address each tab is being retried for after a dropped connection, and
/// how many retries it has had.
#[cfg(windows)]
static DROPPED_RETRIES: std::sync::OnceLock<
    parking_lot::Mutex<std::collections::HashMap<String, (String, usize)>>,
> = std::sync::OnceLock::new();

/// How long to wait before each retry of a dropped connection. The first is
/// short, the second gives a flaky network (a VPN or a filter that is still
/// settling, a server shedding load) time to come back: a retry made at once
/// failed in the same way for as long as the cause lasted, and the person's
/// own reload a few seconds later was what got through.
#[cfg(windows)]
const DROPPED_RETRY_DELAYS: [std::time::Duration; 2] = [
    std::time::Duration::from_millis(400),
    std::time::Duration::from_millis(1500),
];

/// When to try again, for a failed navigation that is a reset or aborted
/// connection and has retries left. Those often clear on another try (a
/// middlebox or a server's bot protection dropping the first handshake of a
/// visit), which is what pressing reload does by hand. `DROPPED_RETRY_DELAYS`
/// retries per address: a failure after them is real and is shown, and the
/// count starts again. `forget_dropped_retry` clears it once the tab gets
/// anywhere.
#[cfg(windows)]
fn next_dropped_retry(tab_id: &str, url: &str, status: i32) -> Option<std::time::Duration> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_WEB_ERROR_STATUS, COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED,
        COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET,
    };
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return None;
    }
    let status = COREWEBVIEW2_WEB_ERROR_STATUS(status);
    if status != COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED
        && status != COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET
    {
        return None;
    }
    let mut retried = DROPPED_RETRIES.get_or_init(Default::default).lock();
    let tried = match retried.get(tab_id) {
        Some((same, count)) if same == url => *count,
        _ => 0,
    };
    match DROPPED_RETRY_DELAYS.get(tried) {
        Some(delay) => {
            retried.insert(tab_id.to_string(), (url.to_string(), tried + 1));
            Some(*delay)
        }
        None => {
            retried.remove(tab_id);
            None
        }
    }
}

/// Whether `tab_id` is still waiting on a retry of `url` -- not if the person
/// has since gone somewhere else or the tab got anywhere (see
/// `forget_dropped_retry`).
#[cfg(windows)]
fn dropped_retry_pending(tab_id: &str, url: &str) -> bool {
    DROPPED_RETRIES
        .get()
        .is_some_and(|retried| retried.lock().get(tab_id).is_some_and(|(same, _)| same == url))
}

#[cfg(windows)]
fn forget_dropped_retry(tab_id: &str) {
    if let Some(retried) = DROPPED_RETRIES.get() {
        retried.lock().remove(tab_id);
    }
}

/// Reads the engine's error code (`ERR_…`) off the page the engine has just
/// put up — it says far more than the handful of statuses WebView2 reports
/// (an unsafe port, a broken TLS setup, an empty reply all arrive as
/// "unknown") — and shows the browser's page for it.
#[cfg(windows)]
fn show_failure(
    app: &AppHandle,
    tab_id: &str,
    sender: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    url: &str,
    status: i32,
    http_status: i32,
) {
    let russian = crate::ui_text::russian(app);
    let tr = |s| crate::ui_text::tr(russian, s);

    // An HTTP error with nothing to show: the engine reports it as a failed
    // navigation, with the status code alongside.
    //
    // "Nothing to show" is the engine's word, not a measure of the page: it
    // reports a 403/503/405 as a failed navigation even when the site sent a
    // real body — a bot-protection challenge page, whose script then clears
    // the check and reloads. Replacing that with an error page killed the
    // challenge, and left the person looping on a 403 the site would have let
    // through. So the document is looked at first, as for a navigation that
    // succeeded with an error status.
    if http_status >= 400 {
        replace_empty_http_error(app, tab_id, sender, url, http_status);
        return;
    }

    let guessed = guessed_net_error(url);
    let code = if guessed.is_empty() { net_error_name(status) } else { guessed };
    // Only an expired certificate offers "open anyway", and only for the
    // address this page stands for (see `proceed_target`).
    if is_proceedable_cert(code) && url.starts_with("https://") {
        CERT_PROCEED_OFFERS.lock().insert(tab_id.to_string(), url.to_string());
    } else {
        CERT_PROCEED_OFFERS.lock().remove(tab_id);
    }
    let (title, detail, label, icon) = describe_code(code).unwrap_or_else(|| {
        let (title, detail, label) = describe(status);
        (title, detail, label, Icon::for_status(status))
    });
    show_page(app, tab_id, sender, url, tr(title), tr(detail), tr(label), icon, code, None, russian);
}

/// The engine's own name for a failure, for the small print on the page —
/// what Chrome shows (`ERR_NAME_NOT_RESOLVED`), so it can be looked up.
#[cfg(windows)]
fn net_error_name(status: i32) -> &'static str {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    match COREWEBVIEW2_WEB_ERROR_STATUS(status) {
        COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED => "ERR_NAME_NOT_RESOLVED",
        COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED => "ERR_INTERNET_DISCONNECTED",
        COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT => "ERR_CONNECTION_REFUSED",
        COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE => "ERR_ADDRESS_UNREACHABLE",
        COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT => "ERR_CONNECTION_TIMED_OUT",
        COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED => "ERR_CONNECTION_ABORTED",
        COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET => "ERR_CONNECTION_RESET",
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED => "ERR_CERT_DATE_INVALID",
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT => "ERR_CERT_COMMON_NAME_INVALID",
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED => "ERR_CERT_REVOKED",
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID => "ERR_CERT_AUTHORITY_INVALID",
        COREWEBVIEW2_WEB_ERROR_STATUS_CLIENT_CERTIFICATE_CONTAINS_ERRORS => "ERR_BAD_SSL_CLIENT_AUTH_CERT",
        COREWEBVIEW2_WEB_ERROR_STATUS_REDIRECT_FAILED => "ERR_TOO_MANY_REDIRECTS",
        COREWEBVIEW2_WEB_ERROR_STATUS_ERROR_HTTP_INVALID_SERVER_RESPONSE => "ERR_INVALID_RESPONSE",
        COREWEBVIEW2_WEB_ERROR_STATUS_VALID_PROXY_AUTHENTICATION_REQUIRED => "ERR_PROXY_AUTH_REQUESTED",
        COREWEBVIEW2_WEB_ERROR_STATUS_VALID_AUTHENTICATION_CREDENTIALS_REQUIRED => "ERR_INVALID_AUTH_CREDENTIALS",
        COREWEBVIEW2_WEB_ERROR_STATUS_UNEXPECTED_ERROR => "ERR_UNEXPECTED",
        _ => "ERR_FAILED",
    }
}

/// Ports the engine refuses to connect to (Chromium's restricted list):
/// with its own error page switched off, nothing else says that was why.
const RESTRICTED_PORTS: &[u16] = &[
    1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103,
    104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513,
    514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720,
    1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6697, 10080,
];

/// The error code a failed address must have had, when it can be told from
/// the address alone.
fn guessed_net_error(url: &str) -> &'static str {
    let port = tauri::Url::parse(url).ok().and_then(|u| u.port());
    if port.is_some_and(|p| RESTRICTED_PORTS.contains(&p)) {
        "ERR_UNSAFE_PORT"
    } else {
        ""
    }
}

/// Puts one of this module's pages up in place of a failed (or empty)
/// document, keeping the address it was for.
#[cfg(windows)]
#[allow(clippy::too_many_arguments)]
fn show_page(
    app: &AppHandle,
    tab_id: &str,
    sender: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    url: &str,
    title: &str,
    detail: &str,
    label: &str,
    icon: Icon,
    code: &str,
    number: Option<&str>,
    russian: bool,
) {
    use crate::state::browser_state::BrowserState;
    use webview2_com::ExecuteScriptCompletedHandler;
    use windows::core::HSTRING;

    let (best, sound) = {
        let state = app.state::<crate::settings::storage::SettingsState>();
        let settings = state.settings.lock();
        (settings.offline_game_best, settings.offline_game_sound)
    };
    let sprite = if icon.offers_game() { custom_bird(app) } else { None };
    let html = render(url, title, detail, label, icon, code, number, russian, best, sound, sprite.as_deref());
    app.state::<BrowserState>()
        .error_urls
        .lock()
        .insert(tab_id.to_string(), url.to_string());
    let announce = {
        let (app, tab_id, url, title) = (app.clone(), tab_id.to_string(), url.to_string(), title.to_string());
        move || {
            crate::browser_window::emit_to_tab_window(
                &app,
                &tab_id,
                "tab-updated",
                serde_json::json!({ "id": tab_id, "url": url, "title": title }),
            );
        }
    };

    // Written into the failed document itself rather than navigated to:
    // with no second navigation there is nothing in between to see (the
    // engine's page flashed before the replacement arrived), and the
    // failed address stays the history entry, so Back leaves it instead of
    // stepping onto a page of the browser's own.
    let write = format!(
        "(function(){{try{{document.open();document.write({});document.close();return true}}catch(e){{return false}}}})()",
        serde_json::to_string(&html).unwrap_or_default()
    );
    let fallback = {
        let (tab_id, page, html, announce) = (tab_id.to_string(), sender.clone(), html.clone(), announce.clone());
        move || {
            // The engine would not run script in its error document: a page
            // of its own, then, navigated to — let through once by the tab's
            // navigation filter (`take_document_permit`).
            log::info!("tab {tab_id}: error document not scriptable; showing the error page as a page of its own");
            permit_document(&tab_id);
            if let Err(e) = unsafe { page.NavigateToString(&HSTRING::from(html.as_str())) } {
                log::warn!("could not show the error page for tab {tab_id}: {e}");
                return;
            }
            announce();
        }
    };
    let fallback_after_script = fallback.clone();
    let done = ExecuteScriptCompletedHandler::create(Box::new(move |result, json| {
        if result.is_ok() && json.trim() == "true" {
            announce();
        } else {
            fallback_after_script();
        }
        Ok(())
    }));
    if unsafe { sender.ExecuteScript(&HSTRING::from(write), &done) }.is_err() {
        fallback();
    }
}

/// Words for the engine's error codes that WebView2's status cannot tell
/// apart. `None` leaves it to `describe`.
#[cfg(windows)]
fn describe_code(code: &str) -> Option<(&'static str, &'static str, &'static str, Icon)> {
    Some(match code {
        "ERR_UNSAFE_PORT" => (
            "This port is blocked",
            "Drift doesn't open addresses on this port: it's reserved for other kinds of services, and letting pages reach it could be misused.",
            "Port not allowed",
            Icon::Proxy,
        ),
        c if c.starts_with("ERR_SSL_") || c == "ERR_BAD_SSL_CLIENT_AUTH_CERT" => (
            "This site can't provide a secure connection",
            "It uses encryption that is outdated or broken, so Drift couldn't set up a safe connection to it. Nothing was sent.",
            "Secure connection failed",
            Icon::Certificate,
        ),
        "ERR_EMPTY_RESPONSE" => (
            "This site sent nothing back",
            "The server accepted the connection, then closed it without sending a page. The problem is most likely on the site's side.",
            "Empty response",
            Icon::Interrupted,
        ),
        "ERR_INVALID_RESPONSE"
        | "ERR_INVALID_HTTP_RESPONSE"
        | "ERR_CONTENT_DECODING_FAILED"
        | "ERR_CONTENT_LENGTH_MISMATCH"
        | "ERR_INCOMPLETE_CHUNKED_ENCODING"
        | "ERR_HTTP2_PROTOCOL_ERROR"
        | "ERR_QUIC_PROTOCOL_ERROR"
        | "ERR_RESPONSE_HEADERS_TOO_BIG"
        | "ERR_RESPONSE_HEADERS_MULTIPLE_CONTENT_LENGTH"
        | "ERR_RESPONSE_HEADERS_MULTIPLE_LOCATION" => (
            "The site sent a broken response",
            "What came back couldn't be read as a page. This is most likely a fault on the site's side.",
            "Invalid response",
            Icon::Generic,
        ),
        c if c.starts_with("ERR_PROXY_") || c == "ERR_TUNNEL_CONNECTION_FAILED" => (
            "Can't connect through your proxy or VPN",
            "The proxy or VPN set up on this computer isn't answering. Check that it's running, or switch it off and try again.",
            "Proxy unavailable",
            Icon::Proxy,
        ),
        "ERR_NETWORK_CHANGED" | "ERR_NETWORK_IO_SUSPENDED" => (
            "Your network changed",
            "The connection switched networks while the page was loading. Trying again usually works.",
            "Network changed",
            Icon::Offline,
        ),
        "ERR_FILE_NOT_FOUND" => (
            "This file can't be found",
            "There's no file at that location. It may have been moved, renamed or deleted.",
            "File not found",
            Icon::NotFound,
        ),
        "ERR_ACCESS_DENIED" | "ERR_FILE_ACCESS_DENIED" => (
            "Drift can't open this file",
            "Windows didn't allow access to it.",
            "Access denied",
            Icon::Proxy,
        ),
        "ERR_BLOCKED_BY_ADMINISTRATOR" => (
            "Your administrator has blocked this page",
            "A policy set on this computer or network doesn't allow opening it.",
            "Blocked by policy",
            Icon::Proxy,
        ),
        "ERR_BLOCKED_BY_RESPONSE" => (
            "This page refused to open here",
            "The site asked browsers not to show this page this way, so Drift didn't.",
            "Refused by the site",
            Icon::Generic,
        ),
        "ERR_CACHE_MISS" => (
            "This page needs your form sent again",
            "It came from a form you submitted. Trying again sends that form a second time – be careful if it was a payment or an order.",
            "Form resubmission",
            Icon::Redirects,
        ),
        "ERR_ADDRESS_INVALID" | "ERR_INVALID_URL" | "ERR_DISALLOWED_URL_SCHEME" => (
            "This address isn't valid",
            "It isn't written the way a web address should be. Check it for typos.",
            "Invalid address",
            Icon::NotFound,
        ),
        "ERR_ADDRESS_UNREACHABLE" => (
            "This address can't be reached",
            "Nothing on your network leads to it. Check your connection, or whether the address is right.",
            "Address unreachable",
            Icon::Refused,
        ),
        _ => return None,
    })
}

/// Words for an HTTP error the site sent with nothing to show for it.
#[cfg(windows)]
fn describe_http(code: i32) -> (&'static str, &'static str, Icon) {
    match code {
        404 | 410 => (
            "This page doesn't exist",
            "The site is there, but has nothing at this address. The link may be old, or the page was removed.",
            Icon::NotFound,
        ),
        401 | 403 => (
            "You don't have access to this page",
            "The site refused to show it to you. You may need to sign in, or the page is private.",
            Icon::Proxy,
        ),
        429 => (
            "Too many requests",
            "The site is limiting how often it can be visited. Wait a minute and try again.",
            Icon::Timeout,
        ),
        502 | 504 => (
            "The site's server didn't answer",
            "A server on the way to the site got no reply from it. This is usually temporary.",
            Icon::Refused,
        ),
        503 => (
            "The site is temporarily unavailable",
            "It may be down for maintenance or overloaded. Try again in a few minutes.",
            Icon::Timeout,
        ),
        c if c >= 500 => (
            "The site ran into a problem",
            "Something broke on the site's own server. It isn't your connection – try again in a little while.",
            Icon::Generic,
        ),
        _ => (
            "The site couldn't handle this request",
            "It answered with an error and nothing to show. Trying again, or going back, usually helps.",
            Icon::Generic,
        ),
    }
}

/// A page that loaded as an HTTP error (`code` ≥ 400) gets the browser's
/// own page only if the site sent nothing to show with it — Chrome's rule.
/// A site's own "not found" page is left alone.
#[cfg(windows)]
fn replace_empty_http_error(
    app: &AppHandle,
    tab_id: &str,
    sender: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    url: &str,
    code: i32,
) {
    use webview2_com::ExecuteScriptCompletedHandler;
    use windows::core::HSTRING;

    // A page with a script or a frame is not empty even if it has drawn
    // nothing yet: challenge pages build their content from script.
    const IS_EMPTY: &str = "(function(){if(document.scripts.length||document.querySelector('iframe'))return false;var b=document.body;if(!b)return true;return b.children.length===0&&!(b.textContent||'').trim()})()";
    let (app, tab_id, page, url) = (app.clone(), tab_id.to_string(), sender.clone(), url.to_string());
    let check = ExecuteScriptCompletedHandler::create(Box::new(move |_, json| {
        if json.trim() != "true" {
            return Ok(());
        }
        let russian = crate::ui_text::russian(&app);
        let tr = |s| crate::ui_text::tr(russian, s);
        let (title, detail, icon) = describe_http(code);
        log::info!(
            "tab {tab_id}: {} answered HTTP {code} with an empty page",
            crate::url_policy::normalize_host(&url)
        );
        let number = code.to_string();
        let label = format!("{} {code}", tr("Error"));
        show_page(&app, &tab_id, &page, &url, tr(title), tr(detail), &label, icon, &format!("HTTP {code}"), Some(&number), russian);
        Ok(())
    }));
    let _ = unsafe { sender.ExecuteScript(&HSTRING::from(IS_EMPTY), &check) };
}

/// The engine's error code (`ERR_NAME_NOT_RESOLVED`…) as the status
/// `describe` takes.
#[cfg(windows)]
fn status_from_net_error(code: &str) -> i32 {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    let status = match code {
        "ERR_NAME_NOT_RESOLVED" | "ERR_NAME_RESOLUTION_FAILED" => COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED,
        "ERR_INTERNET_DISCONNECTED" | "ERR_NETWORK_CHANGED" => COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED,
        "ERR_CONNECTION_REFUSED" | "ERR_ADDRESS_UNREACHABLE" => COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT,
        "ERR_CONNECTION_TIMED_OUT" | "ERR_TIMED_OUT" => COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT,
        "ERR_CONNECTION_RESET" | "ERR_CONNECTION_CLOSED" => COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET,
        "ERR_CONNECTION_ABORTED" => COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED,
        "ERR_TOO_MANY_REDIRECTS" => COREWEBVIEW2_WEB_ERROR_STATUS_REDIRECT_FAILED,
        code if code.starts_with("ERR_CERT_") => COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID,
        _ => COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN,
    };
    status.0
}

/// Covers the navigation that failed before `install` could hear about it.
///
/// A tab's webview is created already navigating to its address, and the
/// handler above is attached a moment later. A failure that quick — no
/// network at all, where the name lookup fails at once, as when a session
/// is restored offline — finished before anything was listening, and the
/// engine's own error page, signed by another browser, stayed on screen.
/// So, once attached, ask whether the main frame is already showing an
/// error (`unreachableUrl` in the frame tree) and, if the handler has not
/// run in the meantime, treat it as the failure it was.
#[cfg(windows)]
fn replace_early_failure(
    webview2: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    app: AppHandle,
    tab_id: String,
    completed: std::sync::Arc<std::sync::atomic::AtomicBool>,
) {
    use std::sync::atomic::Ordering;
    use webview2_com::{CallDevToolsProtocolMethodCompletedHandler, ExecuteScriptCompletedHandler};
    use windows::core::HSTRING;

    let sender = webview2.clone();
    let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, json| {
        if result.is_err() || completed.load(Ordering::SeqCst) {
            return Ok(());
        }
        let tree: serde_json::Value = serde_json::from_str(&json).unwrap_or_default();
        let Some(url) = tree["frameTree"]["frame"]["unreachableUrl"].as_str().map(str::to_string) else {
            return Ok(());
        };
        // The error code is in the engine's page itself; without it the
        // page still says the site did not load, just less precisely.
        let (app, tab_id, page, completed) = (app.clone(), tab_id.clone(), sender.clone(), completed.clone());
        let read_code = ExecuteScriptCompletedHandler::create(Box::new(move |_, code| {
            if completed.load(Ordering::SeqCst) {
                return Ok(());
            }
            let code: String = serde_json::from_str(&code).unwrap_or_default();
            log::info!(
                "tab {tab_id}: {} failed before the error page was hooked ({code})",
                crate::url_policy::normalize_host(&url)
            );
            handle_failure(&app, &tab_id, &page, &url, status_from_net_error(&code), 0);
            Ok(())
        }));
        let script = "(function(){try{var d=window.loadTimeDataRaw||(window.loadTimeData&&loadTimeData.data_)||{};return String(d.errorCode||'')}catch(e){return ''}})()";
        let _ = unsafe { sender.ExecuteScript(&HSTRING::from(script), &read_code) };
        Ok(())
    }));
    let _ = unsafe {
        webview2.CallDevToolsProtocolMethod(&HSTRING::from("Page.getFrameTree"), &HSTRING::from("{}"), &done)
    };
}

/// When each tab was last reported as not responding.
#[cfg(windows)]
static UNRESPONSIVE_REPORTED: std::sync::LazyLock<parking_lot::Mutex<std::collections::HashMap<String, std::time::Instant>>> =
    std::sync::LazyLock::new(Default::default);

/// Tells the chrome a tab's page has hung (`tab-unresponsive`), so it can
/// ask whether to wait or reload — Chrome's "Page unresponsive" dialog.
/// The engine repeats the event every few seconds for as long as the page
/// stays stuck; the question is asked at most once in half a minute.
#[cfg(windows)]
fn report_unresponsive(app: &AppHandle, tab_id: &str) {
    let now = std::time::Instant::now();
    {
        let mut reported = UNRESPONSIVE_REPORTED.lock();
        if reported
            .get(tab_id)
            .is_some_and(|at| now.duration_since(*at) < std::time::Duration::from_secs(30))
        {
            return;
        }
        reported.insert(tab_id.to_string(), now);
    }
    log::warn!("tab {tab_id}: the page stopped responding");
    crate::browser_window::emit_to_tab_window(app, tab_id, "tab-unresponsive", serde_json::json!({ "id": tab_id }));
}

/// Hooks `ProcessFailed` on a tab's webview so a renderer that dies takes
/// the tab to a page that says so, instead of leaving a blank rectangle.
///
/// `NavigationCompleted` — which `install` above hangs off — only fires
/// while a navigation is in flight, so it says nothing about a page that
/// loaded fine and *then* had its renderer killed (an out-of-memory kill, a
/// crash in the page's own code path, the process being terminated from
/// Task Manager). Nothing else in the app watched for that either, so the
/// tab simply went white and stayed white: no message, no Reload prompt,
/// and an address bar still showing a URL that no longer had a document
/// behind it. This is the only event WebView2 raises for it.
///
/// Only `RENDER_PROCESS_EXITED` is acted on. The other kinds are
/// deliberately left alone: `BROWSER_PROCESS_EXITED` means this webview
/// object is already dead and cannot be navigated at all (recovering from
/// that needs the whole environment rebuilt, which is out of scope here);
/// `RENDER_PROCESS_UNRESPONSIVE` fires repeatedly for a page that is merely
/// busy and usually recovers on its own, so replacing the document would
/// throw away a page that was about to come back; and the GPU/utility/frame
/// kinds are recovered by the engine itself without the page being lost.
#[cfg(windows)]
pub fn install_crash_handler(
    webview2: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    app: AppHandle,
    tab_id: String,
) {
    use webview2_com::take_pwstr;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
    };
    use webview2_com::ProcessFailedEventHandler;
    use windows::core::{HSTRING, PWSTR};

    use crate::state::browser_state::BrowserState;

    let handler = ProcessFailedEventHandler::create(Box::new(move |sender, args| {
        let (Some(sender), Some(args)) = (sender, args) else {
            return Ok(());
        };

        let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
        let _ = unsafe { args.ProcessFailedKind(&mut kind) };
        if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE {
            report_unresponsive(&app, &tab_id);
            return Ok(());
        }
        if kind != COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
            return Ok(());
        }

        log::warn!("renderer process for tab {tab_id} exited unexpectedly");

        let mut uri = PWSTR::null();
        let _ = unsafe { sender.Source(&mut uri) };
        let source = take_pwstr(uri);
        let url = if source.starts_with("http://") || source.starts_with("https://") {
            source
        } else {
            app.state::<BrowserState>()
                .tabs
                .lock()
                .iter()
                .find(|t| t.id == tab_id)
                .map(|t| t.url.clone())
                .unwrap_or_default()
        };
        if !(url.starts_with("http://") || url.starts_with("https://")) {
            return Ok(());
        }

        let russian = crate::ui_text::russian(&app);
        let tr = |s| crate::ui_text::tr(russian, s);
        let title = tr("This page stopped running");
        let html = render(
            &url,
            title,
            tr("The process drawing this tab exited unexpectedly, so the page is gone. Reloading usually brings it straight back."),
            tr("Renderer stopped"),
            Icon::Crashed,
            "",
            None,
            russian,
            0,
            false,
            None,
        );

        app.state::<BrowserState>()
            .error_urls
            .lock()
            .insert(tab_id.clone(), url.clone());

        permit_document(&tab_id);
        if let Err(e) = unsafe { sender.NavigateToString(&HSTRING::from(html)) } {
            log::warn!("could not show the crash page for tab {tab_id}: {e}");
            return Ok(());
        }

        crate::browser_window::emit_to_tab_window(&app, &tab_id, "tab-updated", serde_json::json!({ "id": tab_id, "url": url, "title": title }),
        );
        Ok(())
    }));

    let mut token = 0i64;
    let _ = unsafe { webview2.add_ProcessFailed(&handler, &mut token) };
}

#[cfg(windows)]
fn html_escape(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            '&' => "&amp;".to_string(),
            '<' => "&lt;".to_string(),
            '>' => "&gt;".to_string(),
            '"' => "&quot;".to_string(),
            '\'' => "&#39;".to_string(),
            other => other.to_string(),
        })
        .collect()
}

/// The failed URL is attacker-influenced text (anything can be typed or
/// linked to), and it goes into a `<script>` as a literal — `serde_json`
/// produces a correctly quoted and escaped JS string, including the
/// `</script>` sequence that would otherwise close the block early.
#[cfg(windows)]
fn js_string(s: &str) -> String {
    serde_json::to_string(s)
        .unwrap_or_else(|_| "\"about:blank\"".to_string())
        .replace('<', "\\u003c")
}

/// Whether HTTPS-Only mode covers `url`'s host — then a plain-HTTP retry
/// would only be redirected straight back to HTTPS by the request filter
/// (`adblock::webview_filter`), so the error page is the honest outcome.
#[cfg(windows)]
fn https_only_applies(app: &AppHandle, url: &str) -> bool {
    let settings = app.state::<crate::settings::storage::SettingsState>();
    let settings = settings.settings.lock();
    settings.https_only_mode
        && !tauri::Url::parse(url)
            .ok()
            .and_then(|u| u.host_str().map(str::to_ascii_lowercase))
            .is_some_and(|host| {
                crate::url_policy::host_matches_list(&settings.https_only_allowlist, &host)
            })
}

/// Where a tab should go instead of the error page, when an `https://` URL
/// that Drift guessed for a scheme-less address (see `navigate_to`'s
/// `http_fallback`) fails in a way plain HTTP can plausibly cure.
///
/// Typing `example.com` is not a request for HTTPS — it is a request for
/// that site, and before browsers started guessing `https://` it meant
/// `http://`. Plenty of sites still only answer on port 80, and what they do
/// on 443 varies: refuse the connection, reset it, return nothing, speak
/// broken TLS, present a certificate for some other name, or drop the
/// packets until the connection times out. Every one of those used to end
/// on an error page in Drift for a site that works in any other browser;
/// Other browsers retry over HTTP instead, and this does the same.
///
/// Only for statuses that describe the HTTPS attempt failing: an unknown
/// host, an offline machine or a server that answered (auth, redirect loop)
/// would fail identically over HTTP. And only while still on the host the
/// user typed (a `www.` redirect counts) — a failure after the page sent
/// the tab somewhere else belongs to that other site.
#[cfg(windows)]
pub fn http_fallback_target(attempted: &str, failed: &str, status: i32) -> Option<String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;

    let curable = [
        COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT,
        COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET,
        COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED,
        COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT,
        COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE,
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED,
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID,
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED,
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT,
        COREWEBVIEW2_WEB_ERROR_STATUS_ERROR_HTTP_INVALID_SERVER_RESPONSE,
        COREWEBVIEW2_WEB_ERROR_STATUS_UNEXPECTED_ERROR,
        COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN,
    ];
    if !curable.iter().any(|s| s.0 == status) {
        return None;
    }

    let attempted = tauri::Url::parse(attempted).ok()?;
    let mut failed = tauri::Url::parse(failed).ok()?;
    if failed.scheme() != "https" {
        return None;
    }
    let bare = |host: &str| host.trim_start_matches("www.").to_ascii_lowercase();
    if bare(attempted.host_str()?) != bare(failed.host_str()?) {
        return None;
    }
    failed.set_scheme("http").ok()?;
    Some(failed.to_string())
}

/// What the person typed, when a guessed `https://` address failed because
/// the host does not exist -- `None` for any other failure, or once the
/// page has moved to another host.
#[cfg(windows)]
pub fn unresolved_typed_query(attempted: &str, failed: &str, status: i32) -> Option<String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED;
    if status != COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED.0 {
        return None;
    }
    let attempted = tauri::Url::parse(attempted).ok()?;
    let failed = tauri::Url::parse(failed).ok()?;
    if attempted.host_str()? != failed.host_str()? {
        return None;
    }
    let mut typed = attempted.host_str()?.to_string();
    if attempted.path() != "/" {
        typed.push_str(attempted.path());
    }
    if let Some(q) = attempted.query() {
        typed.push('?');
        typed.push_str(q);
    }
    Some(typed)
}

/// The search URL for `query` on the engine this tab searches with -- the
/// same choice `activeSearchEngineId`/`buildSearchUrl` make in the chrome.
fn search_url_for_tab(app: &tauri::AppHandle, tab_id: &str, query: &str) -> String {
    use crate::state::browser_state::BrowserState;
    let incognito = app
        .state::<BrowserState>()
        .tabs
        .lock()
        .iter()
        .any(|t| t.id == tab_id && t.incognito);
    let settings_state = app.state::<crate::settings::storage::SettingsState>();
    let settings = settings_state.settings.lock();
    let engine = if incognito && !settings.incognito_search_engine.is_empty() {
        settings.incognito_search_engine.as_str()
    } else {
        settings.search_engine.as_str()
    };
    let template = settings
        .custom_engines
        .iter()
        .find(|e| e.keyword == engine)
        .map(|e| e.url_template.clone())
        .or_else(|| {
            (engine == "custom" && settings.custom_search_url.contains("%s"))
                .then(|| settings.custom_search_url.clone())
        })
        .unwrap_or_else(|| builtin_search_template(engine).to_string());
    fill_search_template(&template, query)
}

fn builtin_search_template(engine: &str) -> &'static str {
    match engine {
        "duckduckgo" => "https://duckduckgo.com/?q=%s",
        "bing" => "https://www.bing.com/search?q=%s",
        "yandex" => "https://yandex.ru/search/?text=%s",
        _ => "https://www.google.com/search?q=%s",
    }
}

fn fill_search_template(template: &str, query: &str) -> String {
    template.replace("%s", &crate::commands::suggestions::urlencoding_encode(query))
}

#[cfg(all(test, windows))]
mod tests {
    use super::http_fallback_target;

    #[test]
    fn the_game_is_on_connection_failures_and_shown_only_when_offline() {
        use super::{render, Icon, OFFLINE_GAME_JS};
        let page = |icon| render("https://example.com/", "t", "d", "l", icon, "ERR_X", None, false, 0, false, None);
        let offline = page(Icon::Offline);
        assert!(offline.contains("id=\"game\""));
        assert!(offline.contains("DriftGameLogic"));
        assert!(offline.contains("addEventListener('online'"));
        assert!(!offline.contains("game conditional"), "the no-connection page always shows it");
        // A machine with no network reports all sorts of errors, and a connected
        // adapter with no internet behind it counts as online: where the failure
        // is about the connection itself, the game is always there.
        for failure in [Icon::Interrupted, Icon::Timeout, Icon::Proxy] {
            let text = page(failure);
            assert!(text.contains("id=\"game\""));
            assert!(!text.contains("class=\"game conditional\""), "always shown on a connection failure");
        }
        // Where a typo or a closed port is as likely as a lost connection, it
        // is there but only turned on while the system says it is offline.
        for failure in [Icon::NotFound, Icon::Refused] {
            let text = page(failure);
            assert!(text.contains("class=\"game conditional\""));
            assert!(text.contains("navigator.onLine === false"));
            assert!(text.contains(".game.conditional { display: none; }"));
        }
        // Not where the connection was never the question.
        for other in [Icon::Certificate, Icon::Crashed, Icon::Redirects] {
            let text = page(other);
            assert!(!text.contains("id=\"game\""), "nothing to play about a bad certificate");
            assert!(!text.contains("DriftGameLogic"));
        }
        // A closing script tag in the game would end the page's own script
        // early and leave the rest of the file on screen as text.
        assert!(!OFFLINE_GAME_JS.to_lowercase().contains("</script"));
    }

    #[test]
    fn a_reported_best_is_read_off_the_game_address_and_nothing_else() {
        use super::parse_game_best;
        assert_eq!(parse_game_best("https://drift-game-best.invalid/?best=17"), Some(17));
        assert_eq!(parse_game_best("https://drift-game-best.invalid/?x=1&best=3"), Some(3));
        assert_eq!(parse_game_best("https://drift-game-best.invalid/?best=99999999"), Some(99_999), "capped");
        assert_eq!(parse_game_best("https://drift-game-best.invalid/?best=-4"), None);
        assert_eq!(parse_game_best("https://drift-game-best.invalid/?best=abc"), None);
        assert_eq!(parse_game_best("https://drift-game-best.invalid/"), None);
        assert_eq!(parse_game_best("https://example.com/?best=17"), None, "another host is not a report");
        assert_eq!(parse_game_best("https://drift-game-best.invalid.example.com/?best=17"), None);
        assert_eq!(parse_game_best("not an address"), None);
        use super::parse_game_sound;
        assert_eq!(parse_game_sound("https://drift-game-best.invalid/?sound=1"), Some(true));
        assert_eq!(parse_game_sound("https://drift-game-best.invalid/?sound=0"), Some(false));
        assert_eq!(parse_game_sound("https://drift-game-best.invalid/?sound=2"), None);
        assert_eq!(parse_game_sound("https://drift-game-best.invalid/?best=3"), None);
        assert_eq!(parse_game_sound("https://example.com/?sound=1"), None);
    }

    #[test]
    fn the_best_on_record_is_written_into_the_page() {
        use super::{render, Icon};
        let text = render("https://example.com/", "t", "d", "l", Icon::Offline, "ERR_X", None, false, 23, true, Some("data:image/png;base64,AAAA"));
        assert!(text.contains("data-sound=\"1\""));
        assert!(text.contains("data-sprite=\"data:image/png;base64,AAAA\""));
        let plain = render("https://example.com/", "t", "d", "l", Icon::Offline, "ERR_X", None, false, 0, false, None);
        assert!(plain.contains("data-sound=\"0\"") && !plain.contains("data-sprite=\""));
        assert!(text.contains("data-saved-best=\"23\""));
    }

    #[test]
    fn the_game_page_is_in_russian_when_the_interface_is() {
        use super::{render, Icon};
        let text = render("https://example.com/", "t", "d", "l", Icon::Offline, "ERR_X", None, true, 12, false, None);
        assert!(text.contains("Пробел или клик – взлёт"));
        assert!(text.contains("Рекорд"));
    }

    #[test]
    fn a_typed_name_with_no_such_host_becomes_a_search() {
        use super::{fill_search_template, unresolved_typed_query};
        let dns = COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED.0;
        assert_eq!(
            unresolved_typed_query("https://node.js/", "https://node.js/", dns).as_deref(),
            Some("node.js")
        );
        assert_eq!(
            unresolved_typed_query("https://readme.io/docs?x=1", "https://readme.io/docs?x=1", dns)
                .as_deref(),
            Some("readme.io/docs?x=1")
        );
        assert_eq!(
            unresolved_typed_query("https://node.js/", "https://node.js/", COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT.0),
            None,
            "a real host that timed out is not a search"
        );
        assert_eq!(
            unresolved_typed_query("https://a.com/", "https://b.com/", dns),
            None,
            "the page went elsewhere"
        );
        assert_eq!(
            fill_search_template("https://www.google.com/search?q=%s", "vue.js"),
            "https://www.google.com/search?q=vue.js"
        );
    }
    use webview2_com::Microsoft::Web::WebView2::Win32::*;

    const ATTEMPTED: &str = "https://example.com/";

    #[test]
    fn open_anyway_is_honoured_only_for_the_page_that_offered_it() {
        use super::{expired_cert_allowed, proceed_target, CERT_PROCEED_OFFERS};
        let url = "https://www.expired-test.example/path?a=1";
        let ask = |u: &str| {
            format!(
                "https://drift-cert-proceed.invalid/?u={}",
                tauri::Url::parse_with_params("https://x/", [("u", u)]).unwrap().query().unwrap()[2..].to_string()
            )
        };

        // No page offered it: a site's own tab sending itself here means nothing.
        assert_eq!(proceed_target("t-cert", &ask(url)), None);
        assert!(!expired_cert_allowed(url));

        CERT_PROCEED_OFFERS.lock().insert("t-cert".into(), url.into());
        // Another tab, another address, or another host are all refused.
        assert_eq!(proceed_target("t-other", &ask(url)), None);
        assert_eq!(proceed_target("t-cert", &ask("https://evil.example/")), None);
        assert_eq!(proceed_target("t-cert", "https://example.com/?u=x"), None);
        assert!(!expired_cert_allowed(url));

        assert_eq!(proceed_target("t-cert", &ask(url)).as_deref(), Some(url));
        assert!(expired_cert_allowed(url));
        assert!(expired_cert_allowed("https://WWW.expired-test.example/else"));
        assert!(!expired_cert_allowed("https://other.example/"));
        // Spent: the offer is used up by the first press.
        assert_eq!(proceed_target("t-cert", &ask(url)), None);
    }

    #[test]
    fn a_dropped_connection_is_retried_twice_with_a_growing_pause_then_shown() {
        use super::{dropped_retry_pending, forget_dropped_retry, next_dropped_retry, DROPPED_RETRY_DELAYS};
        let reset = COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET.0;
        let aborted = COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED.0;
        let timeout = COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT.0;
        let url = "https://itch.io/";

        assert_eq!(next_dropped_retry("t-retry", url, reset), Some(DROPPED_RETRY_DELAYS[0]));
        assert!(dropped_retry_pending("t-retry", url));
        assert_eq!(next_dropped_retry("t-retry", url, aborted), Some(DROPPED_RETRY_DELAYS[1]));
        assert_eq!(next_dropped_retry("t-retry", url, reset), None, "the failure after the retries is shown");
        assert!(!dropped_retry_pending("t-retry", url), "mark cleared after showing");
        assert_eq!(
            next_dropped_retry("t-retry", url, reset),
            Some(DROPPED_RETRY_DELAYS[0]),
            "the next visit starts over"
        );
        forget_dropped_retry("t-retry");
        assert!(!dropped_retry_pending("t-retry", url), "a tab that got somewhere has nothing pending");
        assert_eq!(next_dropped_retry("t-retry", url, reset), Some(DROPPED_RETRY_DELAYS[0]));
        // A different address is its own first failure, and the old one is no
        // longer waited for.
        assert_eq!(next_dropped_retry("t-retry", "https://other.example/", reset), Some(DROPPED_RETRY_DELAYS[0]));
        assert!(!dropped_retry_pending("t-retry", url));
        forget_dropped_retry("t-retry");

        assert_eq!(next_dropped_retry("t-retry", url, timeout), None);
        assert_eq!(next_dropped_retry("t-retry", "file:///a.html", reset), None);
    }

    #[test]
    fn a_site_without_https_falls_back_to_http() {
        for status in [
            COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT,
            COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET,
            COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED,
            COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT,
            COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE,
            COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID,
            COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT,
            COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN,
        ] {
            assert_eq!(
                http_fallback_target(ATTEMPTED, "https://example.com/", status.0).as_deref(),
                Some("http://example.com/"),
                "status {}",
                status.0
            );
        }
    }

    /// Failures plain HTTP cannot cure: the name does not exist, the machine
    /// is offline, or the server answered and asked for something.
    #[test]
    fn failures_http_cannot_fix_show_the_error_page() {
        for status in [
            COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED,
            COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED,
            COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED,
            COREWEBVIEW2_WEB_ERROR_STATUS_REDIRECT_FAILED,
            COREWEBVIEW2_WEB_ERROR_STATUS_VALID_AUTHENTICATION_CREDENTIALS_REQUIRED,
            COREWEBVIEW2_WEB_ERROR_STATUS_VALID_PROXY_AUTHENTICATION_REQUIRED,
        ] {
            assert_eq!(
                http_fallback_target(ATTEMPTED, "https://example.com/", status.0),
                None,
                "status {}",
                status.0
            );
        }
    }

    #[test]
    fn keeps_path_and_query_and_follows_a_www_redirect() {
        assert_eq!(
            http_fallback_target(
                "https://example.com/a?b=1",
                "https://www.example.com/a?b=1",
                COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT.0
            )
            .as_deref(),
            Some("http://www.example.com/a?b=1")
        );
    }

    /// The fallback belongs to the one address the user typed. A failure on
    /// some other site the page redirected to is that site's error.
    #[test]
    fn a_failure_elsewhere_is_not_downgraded() {
        assert_eq!(
            http_fallback_target(
                ATTEMPTED,
                "https://other.test/",
                COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT.0
            ),
            None
        );
        assert_eq!(
            http_fallback_target(
                ATTEMPTED,
                "http://example.com/",
                COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT.0
            ),
            None
        );
    }
}
