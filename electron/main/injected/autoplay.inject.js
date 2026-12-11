(function () {
  if (window.__driftAutoplay) return;

  var blocked = __BLOCK__;
  var gestured = false;
  var secret = __CONTROL_TOKEN__;

  function wouldBeAudible(el) {
    if (el.muted) return false;
    if (typeof el.volume === "number" && el.volume === 0) return false;
    return true;
  }

  function allowed(el) {
    return !blocked || gestured || !wouldBeAudible(el);
  }

  var GESTURES = ["pointerdown", "keydown", "touchstart"];
  function onGesture(e) {
    if (!e || e.isTrusted !== true) return;
    gestured = true;
    GESTURES.forEach(function (type) {
      document.removeEventListener(type, onGesture, true);
    });
  }
  GESTURES.forEach(function (type) {
    document.addEventListener(type, onGesture, true);
  });

  var nativePlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    if (!allowed(this)) {
      try {
        this.setAttribute("data-drift-autoplay-blocked", "");
      } catch (e) {}
      return Promise.reject(
        new DOMException("play() blocked by Drift's autoplay setting", "NotAllowedError")
      );
    }
    return nativePlay.apply(this, arguments);
  };

  function disarm(el) {
    if (!blocked || gestured || !wouldBeAudible(el)) return;
    if (el.autoplay) {
      el.autoplay = false;
      try {
        el.removeAttribute("autoplay");
      } catch (e) {}
    }
    if (!el.paused) {
      try {
        el.pause();
      } catch (e) {}
    }
  }

  function sweep(root) {
    if (!root || !root.querySelectorAll) return;
    var media = root.querySelectorAll("video, audio");
    for (var i = 0; i < media.length; i++) disarm(media[i]);
    if (root.tagName === "VIDEO" || root.tagName === "AUDIO") disarm(root);
  }

  var observer = new MutationObserver(function (records) {
    if (!blocked || gestured) return;
    for (var i = 0; i < records.length; i++) {
      var added = records[i].addedNodes;
      for (var j = 0; j < added.length; j++) sweep(added[j]);
    }
  });

  function start() {
    sweep(document);
    if (document.documentElement) {
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }

  function setBlocked(next) {
    blocked = !!next;
    if (blocked) sweep(document);
  }

  Object.defineProperty(window, "__driftAutoplay", {
    value: Object.freeze({
      setBlocked: function (next, token) {
        if (token === secret) setBlocked(next);
      },
      allow: function (token) {
        if (token !== secret) return;
        gestured = true;
        observer.disconnect();
      },
    }),
    writable: false,
    enumerable: false,
    configurable: false,
  });

  try {
    window.__DRIFT__.core.invoke("plugin:page-bridge|autoplay_policy", {}).then(function (b) {
      if (typeof b === "boolean") setBlocked(b);
    }, function () {});
  } catch (e) {}
})();