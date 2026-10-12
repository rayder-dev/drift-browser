//! Forces a dark appearance on web pages that have no dark theme of their own
//! (`settings.force_dark_web_content`), using Chromium's own auto dark mode
//! -- the engine behind `chrome://flags/#enable-force-dark` -- switched on
//! per tab through the DevTools protocol
//! (`Emulation.setAutoDarkModeOverride`).
//!
//! It used to be a CSS filter, `invert(1) hue-rotate(180deg)` on the whole
//! page with a second inversion on every image and video to cancel the first.
//! That could never be right: a thumbnail drawn as a CSS background is not an
//! `<img>` and stayed negative; SVG icons were flipped back to dark-on-dark;
//! the counter-inversion on a video had to climb to the player wrapper, which
//! flipped the player's own buttons and gave them odd shadows; and anywhere
//! two counter-inversions nested, the picture came out negative again.
//! Chromium's dark mode recolours backgrounds, borders and text element by
//! element and leaves images and video as they are, which is exactly what the
//! feature is for. It also leaves alone a page that declares its own dark
//! colour scheme.
//!
//! What stays in the page is small: the per-site exception (kept in the
//! site's own localStorage, so it survives restarts) and a report of it to
//! Rust through `report_site_force_dark`, which is what actually turns the
//! mode on or off for the tab. Each navigation starts from the global setting
//! (`apply_for_url`, called when a page starts loading) and the page's report
//! then corrects it for an excepted site.
//!
//! Rust->page over `eval` and page->Rust over a `page-bridge` command, not
//! `window.__TAURI__.event`: content webviews only get an ACL grant for remote
//! origins through `capabilities/page-bridge.json`, and that grants exactly the
//! page-bridge plugin's commands.

/// `__INITIAL_ENABLED__` is substituted with `true`/`false` per tab at
/// webview-creation time.
const TEMPLATE: &str = r##"(function () {
  // The browser's own pages follow the browser's theme.
  if (location.hostname === "tauri.localhost") return;
  if (window.__driftForceDarkInstalled) return;
  window.__driftForceDarkInstalled = true;

  var globalEnabled = __INITIAL_ENABLED__;

  // Video players keep their own colours. Chromium's dark mode recolours
  // what looks like a light surface, and a player's controls are exactly
  // that: white icons, bars and sliders drawn over the picture, which came
  // out dark on dark -- a volume button, play/pause and the progress bar
  // all but gone. `color-scheme: only light` is the engine's own opt-out and
  // covers everything inside the element it is set on, so it goes on the
  // player: the video's ancestors for as long as they stay about the video's
  // size (the wrapper that holds the controls), stopping at the first one
  // that is plainly the page around it. In every frame, embedded players
  // included.
  function playerFor(video) {
    var rect = video.getBoundingClientRect();
    var area = rect.width * rect.height;
    if (area <= 0) return video;
    var best = video;
    var current = video.parentElement;
    for (var depth = 0; current && depth < 5; depth++) {
      var r = current.getBoundingClientRect();
      var a = r.width * r.height;
      if (a <= 0 || a > area * 1.8) break;
      best = current;
      current = current.parentElement;
    }
    return best;
  }

  function keepPlayerLight(video) {
    var player = playerFor(video);
    if (player.__driftLight) return;
    player.__driftLight = true;
    player.style.setProperty("color-scheme", "only light", "important");
  }

  function scanPlayers() {
    if (!globalEnabled) return;
    var videos = document.getElementsByTagName("video");
    for (var i = 0; i < videos.length; i++) keepPlayerLight(videos[i]);
  }

  var scanQueued = false;
  function queueScan() {
    if (scanQueued || !globalEnabled) return;
    scanQueued = true;
    setTimeout(function () {
      scanQueued = false;
      scanPlayers();
    }, 250);
  }

  // A video has no size until its metadata is in, so the player it belongs
  // to is found again once it can be measured.
  ["loadedmetadata", "play", "playing"].forEach(function (name) {
    document.addEventListener(
      name,
      function (e) {
        if (globalEnabled && e.target && e.target.tagName === "VIDEO") keepPlayerLight(e.target);
      },
      true
    );
  });
  function watchForPlayers() {
    if (!document.documentElement || !window.MutationObserver) return;
    new MutationObserver(queueScan).observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
    queueScan();
  }
  if (document.documentElement) watchForPlayers();
  else document.addEventListener("DOMContentLoaded", watchForPlayers);

  // Only the top document owns the tab's appearance; an iframe reporting
  // would speak for a site that is not the one in the address bar.
  if (window.self !== window.top) return;

  var EXCEPTION_KEY = "drift-no-dark-" + location.hostname;

  // Every localStorage access is guarded: a site whose storage is blocked
  // throws on plain property access. Unreadable means not excepted.
  function isSiteExcepted() {
    try {
      return localStorage.getItem(EXCEPTION_KEY) === "1";
    } catch (e) {
      return false;
    }
  }

  function setSiteExcepted(next) {
    try {
      if (next) localStorage.setItem(EXCEPTION_KEY, "1");
      else localStorage.removeItem(EXCEPTION_KEY);
    } catch (e) {}
  }

  // Tells Rust whether this site is excepted. Rust combines it with the
  // global setting, switches the tab's dark mode accordingly, and passes the
  // state on to the address bar's sun/moon button.
  //
  // Only an excepted site has anything to say unprompted. Rust starts every
  // page on the global setting (`apply_for_url`) and the address bar starts
  // every page at "not excepted", so "not excepted" is already known – and
  // reporting it from every page ever loaded was a page-bridge call that a
  // strict Content-Security-Policy refuses, visibly to the site, naming this
  // browser. `force` is for the toggle, whose answer is wanted either way.
  function reportState(force) {
    if (!force && !isSiteExcepted()) return;
    try {
      window.__TAURI__.core
        .invoke("plugin:page-bridge|report_site_force_dark", { disabled: isSiteExcepted() })
        .catch(function () {});
    } catch (e) {}
  }

  // Driven from Rust via `webview.eval`.
  window.__driftForceDark = {
    /** Global `force_dark_web_content` setting changed while tabs are open. */
    setGlobal: function (next) {
      globalEnabled = !!next;
      queueScan();
      reportState();
    },
    /** Address-bar per-site toggle: flip the exception and report it. */
    toggleSite: function () {
      setSiteExcepted(!isSiteExcepted());
      reportState(true);
    },
    /** Answers a state poll (e.g. the tab becoming active again) – silent
     * for a site with no exception, which is the state assumed already. */
    reportState: function () {
      reportState(false);
    },
  };

  // A page that is dark by design is left as it is. Chromium's dark mode can
  // only tell a page is dark if the page says so (`color-scheme`), so on one
  // that does not it recoloured the pale textures and images of the dark
  // design and left the pale text standing on them: a navigation panel came out
  // light grey with light grey letters (kinogo.ec). Light text on a dark ground
  // is the sign, and the ground in the middle of the window must be dark too:
  // a black margin around white sheets of paper is not a dark page.
  function lightness(color) {
    var m = /rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)(?:[ ,\/]+([\d.]+))?/.exec(color || "");
    if (!m) return null;
    if (m[4] !== undefined && parseFloat(m[4]) < 0.5) return null;
    return (0.299 * m[1] + 0.587 * m[2] + 0.114 * m[3]) / 255;
  }
  function groundAt(el) {
    for (; el; el = el.parentElement) {
      var l = lightness(getComputedStyle(el).backgroundColor);
      if (l !== null) return l;
    }
    return null;
  }
  function pageIsDarkByDesign() {
    var body = document.body;
    if (!body) return false;
    var text = lightness(getComputedStyle(body).color);
    var ground = groundAt(body);
    if (text === null || ground === null) return false;
    if (!(text > 0.5 && ground < 0.25)) return false;
    var middle = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
    var centre = groundAt(middle);
    return centre === null || centre < 0.35;
  }

  // Reported once, as an exception for this page only: the next page starts
  // from the global setting again (`apply_for_url`), and the address bar's
  // button still turns it back on.
  var darkChecked = false;
  function checkDarkByDesign() {
    if (darkChecked || !globalEnabled || isSiteExcepted()) return;
    try {
      if (!pageIsDarkByDesign()) return;
    } catch (e) {
      return;
    }
    darkChecked = true;
    try {
      window.__TAURI__.core
        .invoke("plugin:page-bridge|report_site_force_dark", { disabled: true })
        .catch(function () {});
    } catch (e) {}
  }
  window.addEventListener("load", function () {
    setTimeout(checkDarkByDesign, 400);
  });
  if (document.readyState === "complete") setTimeout(checkDarkByDesign, 400);

  // Reported at once, not on DOMContentLoaded: an excepted site should lose
  // the dark mode `apply_for_url` gave it before it has painted much.
  reportState();
})();"##;

pub fn script(initial_enabled: bool) -> String {
    TEMPLATE.replace(
        "__INITIAL_ENABLED__",
        if initial_enabled { "true" } else { "false" },
    )
}

/// Switches Chromium's auto dark mode on or off for one webview.
#[cfg(windows)]
pub fn set_auto_dark(webview: &tauri::Webview, enabled: bool) {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows::core::HSTRING;

    // An empty override clears it, which is "off": nothing else in this
    // browser turns the mode on.
    let params = if enabled { r#"{"enabled":true}"# } else { "{}" };
    let _ = webview.with_webview(move |platform_webview| unsafe {
        let Ok(core) = platform_webview.controller().CoreWebView2() else {
            return;
        };
        let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
        let _ = core.CallDevToolsProtocolMethod(
            &HSTRING::from("Emulation.setAutoDarkModeOverride"),
            &HSTRING::from(params),
            &done,
        );
    });
}

#[cfg(not(windows))]
pub fn set_auto_dark(_webview: &tauri::Webview, _enabled: bool) {}

/// Whether a page at `url` gets dark mode before it has said anything about
/// itself: the global setting for a website, never for the browser's own
/// pages, which have a theme of their own.
pub fn wanted_for_url(global: bool, url: &str) -> bool {
    global
        && tauri::Url::parse(url).is_ok_and(|u| {
            matches!(u.scheme(), "http" | "https")
                && !u.host_str().is_some_and(crate::url_policy::is_app_host)
        })
}

/// Called when a tab starts loading a page.
pub fn apply_for_url(app: &tauri::AppHandle, webview: &tauri::Webview, url: &str) {
    use tauri::Manager;
    let global = app
        .state::<crate::settings::storage::SettingsState>()
        .settings
        .lock()
        .force_dark_web_content;
    set_auto_dark(webview, wanted_for_url(global, url));
}

/// Called with the page's own report of its per-site exception.
pub fn apply_reported(app: &tauri::AppHandle, webview: &tauri::Webview, site_disabled: bool) {
    let url = webview.url().map(|u| u.to_string()).unwrap_or_default();
    use tauri::Manager;
    let global = app
        .state::<crate::settings::storage::SettingsState>()
        .settings
        .lock()
        .force_dark_web_content;
    set_auto_dark(webview, !site_disabled && wanted_for_url(global, &url));
}

#[cfg(test)]
mod tests {
    use super::{script, wanted_for_url};

    /// A page that is dark by design must not be recoloured: Chromium turned
    /// the pale textures of a dark site (kinogo.ec's navigation panel) light and
    /// left the pale text on them. The script has to be able to tell, and to say
    /// so for this page only.
    #[test]
    fn the_script_tells_a_page_dark_by_design_and_reports_it_as_an_exception() {
        let js = script(true);
        assert!(js.contains("function pageIsDarkByDesign"));
        assert!(js.contains("report_site_force_dark"));
        // Only the top document speaks for the tab.
        let top_guard = js.find("window.self !== window.top").expect("no top-document guard");
        let detector = js.find("function pageIsDarkByDesign").unwrap();
        assert!(top_guard < detector, "an iframe would speak for the tab");
    }

    #[test]
    fn dark_mode_is_for_websites_only() {
        assert!(wanted_for_url(true, "https://example.com/"));
        assert!(!wanted_for_url(false, "https://example.com/"));
        assert!(!wanted_for_url(true, "http://tauri.localhost/newtab.html"));
        assert!(!wanted_for_url(true, "about:blank"));
    }
}
