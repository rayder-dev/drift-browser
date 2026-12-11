(function () {
  try {
    if (window.__driftVideoAds) return;
    window.__driftVideoAds = true;

    if (/(^|\.)(youtube|youtube-nocookie)\.com$/.test(location.hostname)) return;

    var AD_LABEL = [
      /реклама\s*\d+\s*(?:\/|из)\s*\d+/i,
      /^\s*реклама\s*\d*\s*$/i,
      /\bad\b\s*\d+\s*(?:of|\/)\s*\d+/i,
      /\badvertisement\b/i,
      /\bwerbung\b\s*\d*/i,
      /publicité/i,
    ];

    var SKIP_WAITING = [
      /пропустить\s+(?:через|рекламу\s+через)?\s*\d+/i,
      /skip\s+(?:ad\s+)?in\s*\d+/i,
      /überspringen\s+in\s*\d+/i,
      /\d+\s*(?:сек|s|sec)\b.*пропуст/i,
    ];

    var SKIP_READY = [
      /^\s*пропустить(?:\s+рекламу)?\s*$/i,
      /^\s*skip\s*(?:ad|ads|advertisement)?\s*(?:›|>|»)?\s*$/i,
      /^\s*werbung\s+überspringen\s*$/i,
      /^\s*passer\s+(?:la\s+)?publicité\s*$/i,
    ];

    var MAX_AD_SECONDS = 240;

    var adModeUntil = 0;

    window.addEventListener("message", function (event) {
      var data = event.data;
      if (event.source !== window.parent || window.parent === window) return;
      if (!data || data.__drift !== "ad-mode") return;
      adModeUntil = Date.now() + 2000;
      relayAdMode();
    });

    function relayAdMode() {
      for (var i = 0; i < window.frames.length && i < 12; i++) {
        try { window.frames[i].postMessage({ __drift: "ad-mode" }, "*"); } catch (e) {}
      }
    }

    function matchesAny(patterns, text) {
      for (var i = 0; i < patterns.length; i++) {
        if (patterns[i].test(text)) return true;
      }
      return false;
    }

    function visible(el) {
      if (!el || !el.getBoundingClientRect) return false;
      var rect = el.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) return false;
      var style = el.ownerDocument.defaultView.getComputedStyle(el);
      return style.visibility !== "hidden" && style.display !== "none" && style.opacity !== "0";
    }

    function playerOf(video) {
      var rect = video.getBoundingClientRect();
      var area = rect.width * rect.height;
      if (area <= 0) return video;
      var best = video;
      var current = video.parentElement;
      var depth = 0;
      while (current && depth < 5) {
        var r = current.getBoundingClientRect();
        var a = r.width * r.height;
        if (a <= 0 || a > area * 2.2) break;
        best = current;
        current = current.parentElement;
        depth++;
      }
      return best;
    }

    function elementsIn(root, selector) {
      var out = [];
      if (!root || !root.querySelectorAll) return out;
      try {
        var direct = root.querySelectorAll(selector);
        for (var i = 0; i < direct.length; i++) out.push(direct[i]);
        var all = root.querySelectorAll("*");
        for (var j = 0; j < all.length && j < 2000; j++) {
          if (all[j].shadowRoot) {
            var inner = elementsIn(all[j].shadowRoot, selector);
            for (var k = 0; k < inner.length; k++) out.push(inner[k]);
          }
        }
      } catch (e) {}
      return out;
    }

    function labelledAsAd(root) {
      return scanText(root, AD_LABEL, SKIP_WAITING) !== null;
    }

    function scanText(root, patternsA, patternsB) {
      if (!root) return null;
      var doc = root.ownerDocument || document;
      var walker;
      try {
        walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
      } catch (e) {
        return null;
      }
      var seen = 0;
      var node;
      while ((node = walker.nextNode()) && seen < 1500) {
        seen++;
        var text = (node.nodeValue || "").trim();
        if (!text || text.length > 40) continue;
        if (!matchesAny(patternsA, text) && !(patternsB && matchesAny(patternsB, text))) continue;
        var el = node.parentElement;
        if (!el || !visible(el)) continue;
        return el;
      }

      var hosts = [];
      try {
        var all = root.querySelectorAll ? root.querySelectorAll("*") : [];
        for (var i = 0; i < all.length && i < 2000; i++) {
          if (all[i].shadowRoot) hosts.push(all[i].shadowRoot);
        }
      } catch (e) {}
      for (var j = 0; j < hosts.length; j++) {
        var found = scanText(hosts[j], patternsA, patternsB);
        if (found) return found;
      }
      return null;
    }

    function clickableSkip(root) {
      var el = scanText(root, SKIP_READY, null);
      if (!el) return null;
      if (el.disabled || el.getAttribute("aria-disabled") === "true") return null;
      var button = el.closest ? el.closest("button,a,[role=button]") : null;
      return button && visible(button) ? button : el;
    }

    function videos(root) {
      return elementsIn(root, "video");
    }

    function press(el) {
      var opts = { bubbles: true, cancelable: true, view: el.ownerDocument.defaultView };
      var sequence = ["pointerdown", "mousedown", "pointerup", "mouseup", "click"];
      for (var i = 0; i < sequence.length; i++) {
        var type = sequence[i];
        var Ctor =
          type.indexOf("pointer") === 0 && typeof PointerEvent !== "undefined"
            ? PointerEvent
            : MouseEvent;
        try { el.dispatchEvent(new Ctor(type, opts)); } catch (e) {}
      }
      try { el.click(); } catch (e) {}
    }

    function skipAdIn(video, player) {
      var button = player ? clickableSkip(player) : null;
      if (button) {
        press(button);
        return;
      }

      try {
        if (!video.__driftAdMuted) {
          video.__driftAdMuted = true;
          video.__driftWasMuted = video.muted;
        }
        video.muted = true;
        if (video.playbackRate < 8) {
          video.__driftAdSpedUp = true;
          video.playbackRate = 16;
        }
      } catch (e) {}

      var duration = video.duration;
      if (!isFinite(duration) || duration <= 0 || duration > MAX_AD_SECONDS) return;
      if (video.currentTime >= duration - 0.3) return;
      try {
        video.currentTime = Math.max(0, duration - 0.15);
      } catch (e) {}
    }

    function restore(video) {
      try {
        if (video.__driftAdMuted) {
          video.__driftAdMuted = false;
          video.muted = !!video.__driftWasMuted;
        }
        if (video.__driftAdSpedUp) {
          video.__driftAdSpedUp = false;
          video.playbackRate =
            window.__driftMedia ? window.__driftMedia.rateForRestore() : 1;
        }
      } catch (e) {}
    }

    function looksLikePreroll(video, others) {
      var duration = video.duration;
      if (!isFinite(duration) || duration <= 0 || duration > MAX_AD_SECONDS) return false;
      var box = video.getBoundingClientRect();
      if (box.width < 120 || box.height < 80) return false;
      for (var i = 0; i < others.length; i++) {
        var other = others[i];
        if (other === video || !other.paused) continue;
        var r = other.getBoundingClientRect();
        if (r.width < 120 || r.height < 80) continue;
        if (Math.abs(r.width - box.width) > 8 || Math.abs(r.height - box.height) > 8) continue;
        if (Math.abs(r.left - box.left) > 8 || Math.abs(r.top - box.top) > 8) continue;
        if (isFinite(other.duration) && other.duration <= MAX_AD_SECONDS) continue;
        return true;
      }
      return false;
    }

    function documentShowsAd() {
      var players = elementsIn(document, "video,iframe").filter(visible);
      if (!players.length) return false;
      var labels = labelsIn(document.body || document.documentElement, []);
      for (var i = 0; i < labels.length; i++) {
        for (var j = 0; j < players.length; j++) {
          if (overlaps(labels[i], players[j])) return true;
        }
      }
      return false;
    }

    function labelsIn(root, out) {
      if (!root || out.length >= 20) return out;
      var doc = root.ownerDocument || document;
      var walker;
      try {
        walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
      } catch (e) {
        return out;
      }
      var seen = 0;
      var node;
      while ((node = walker.nextNode()) && seen < 1500 && out.length < 20) {
        seen++;
        var text = (node.nodeValue || "").trim();
        if (!text || text.length > 40) continue;
        if (!matchesAny(AD_LABEL, text) && !matchesAny(SKIP_WAITING, text)) continue;
        var el = node.parentElement;
        if (el && visible(el)) out.push(el);
      }
      try {
        var all = root.querySelectorAll ? root.querySelectorAll("*") : [];
        for (var k = 0; k < all.length && k < 2000; k++) {
          if (all[k].shadowRoot) labelsIn(all[k].shadowRoot, out);
        }
      } catch (e) {}
      return out;
    }

    function overlaps(a, b) {
      var r = a.getBoundingClientRect();
      var p = b.getBoundingClientRect();
      return r.left < p.right && r.right > p.left && r.top < p.bottom && r.bottom > p.top;
    }

    function sweep() {
      var root = document.body || document.documentElement;
      var showsAd = root ? documentShowsAd() : false;
      if (showsAd) relayAdMode();
      var inAdMode = showsAd || Date.now() < adModeUntil;

      var found = videos(document);
      for (var i = 0; i < found.length; i++) {
        var video = found[i];
        if (video.paused || video.readyState < 2) {
          continue;
        }
        var player = playerOf(video);
        if (inAdMode || (player && labelledAsAd(player)) || looksLikePreroll(video, found)) {
          skipAdIn(video, player);
        } else {
          restore(video);
        }
      }

      if (!showsAd || !root) return;
      var button = clickableSkip(root);
      if (button) press(button);
    }

    var reportsLeft = 12;
    var lastReport = "";

    function describe() {
      var found = videos(document);
      var parts = [];
      for (var i = 0; i < found.length && i < 4; i++) {
        var v = found[i];
        parts.push(
          "video" + i +
          " paused=" + v.paused +
          " ready=" + v.readyState +
          " dur=" + (isFinite(v.duration) ? Math.round(v.duration) : "inf") +
          " at=" + Math.round(v.currentTime || 0) +
          " rate=" + v.playbackRate +
          " size=" + Math.round(v.getBoundingClientRect().width) + "x" +
          Math.round(v.getBoundingClientRect().height)
        );
      }
      var root = document.body || document.documentElement;
      return (
        "frame=" + (window.self === window.top ? "top" : "sub") +
        " url=" + String(location.href).slice(0, 90) +
        " frames=" + window.frames.length +
        " videos=" + found.length +
        " label=" + (root ? labelledAsAd(root) : false) +
        " shape=" + (function () {
          var vs = videos(document);
          for (var i = 0; i < vs.length; i++) {
            if (!vs[i].paused && looksLikePreroll(vs[i], vs)) return true;
          }
          return false;
        })() +
        " skipReady=" + (root ? !!clickableSkip(root) : false) +
        " adMode=" + (Date.now() < adModeUntil) +
        (parts.length ? " | " + parts.join(" | ") : "")
      );
    }

    function report() {
      if (!window.__driftVideoAdDebug) return;
      if (reportsLeft <= 0) return;
      var root = document.body || document.documentElement;
      if (!root) return;
      var interesting =
        Date.now() < adModeUntil || labelledAsAd(root) || videos(document).length > 0;
      if (!interesting) return;
      var line = describe();
      if (line === lastReport) return;
      lastReport = line;
      reportsLeft--;
      try {
        window.__DRIFT__.core.invoke("plugin:page-bridge|report_video_ad", { info: line });
      } catch (e) {}
    }

    var FAST_MS = 400;
    var IDLE_MS = 2000;
    var HIDDEN_FACTOR = 4;
    var IDLE_SWEEPS_BEFORE_STANDDOWN = 8;

    var fastTimer = null;
    var quietSweeps = 0;

    function worthSweeping() {
      if (Date.now() < adModeUntil) return true;
      if (document.querySelector && document.querySelector("video")) return true;
      return videos(document).length > 0;
    }

    function runSweep() {
      if (window.__driftAdblockOff) return;
      try { sweep(); } catch (e) {}
      try { report(); } catch (e) {}
    }

    function scaled(ms) {
      return document.hidden ? ms * HIDDEN_FACTOR : ms;
    }

    function startFast() {
      quietSweeps = 0;
      if (fastTimer !== null) return;
      runSweep();
      fastTimer = window.setInterval(function () {
        runSweep();
        if (worthSweeping()) {
          quietSweeps = 0;
        } else if (++quietSweeps >= IDLE_SWEEPS_BEFORE_STANDDOWN) {
          window.clearInterval(fastTimer);
          fastTimer = null;
        }
      }, scaled(FAST_MS));
    }

    ["play", "playing", "loadedmetadata"].forEach(function (type) {
      document.addEventListener(type, startFast, true);
    });

    window.setInterval(function () {
      if (window.__driftAdblockOff) return;
      if (fastTimer === null && worthSweeping()) startFast();
    }, IDLE_MS);

    document.addEventListener("visibilitychange", function () {
      if (fastTimer === null) return;
      window.clearInterval(fastTimer);
      fastTimer = null;
      startFast();
    });

    if (worthSweeping()) startFast();
  } catch (e) {}
})();