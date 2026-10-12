(function () {
  if (window.__driftAutoplay) return;

  var blocked = __BLOCK__;
  var gestured = false;

  function wouldBeAudible(el) {
    if (el.muted) return false;
    if (typeof el.volume === "number" && el.volume === 0) return false;
    return true;
  }

  function allowed(el) {
    return !blocked || gestured || !wouldBeAudible(el);
  }

  ["pointerdown", "keydown", "touchstart"].forEach(function (type) {
    document.addEventListener(
      type,
      function () {
        gestured = true;
      },
      { capture: true, once: true }
    );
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

  // Media routinely arrives long after load, so the document is watched
  // rather than only read once.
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

  window.__driftAutoplay = {
    setBlocked: function (next) {
      blocked = !!next;
      if (blocked) sweep(document);
    },
    // The browser's own controls count as the gesture this waits for.
    allow: function () {
      gestured = true;
      observer.disconnect();
    },
  };
})();