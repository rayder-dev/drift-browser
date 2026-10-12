(function () {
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
})();