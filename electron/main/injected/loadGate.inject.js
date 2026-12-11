(function () {
  if (window.__driftLoadGate) return;
  window.__driftLoadGate = true;
  if (location.protocol === "drift-app:") return;

  var HOLD_MS = 6000;
  var released = document.readyState === "complete";
  var waiting = [];

  var proto = HTMLMediaElement.prototype;
  var nativePlay = proto.play;
  var nativePause = proto.pause;

  function requested() {
    try {
      return !!(navigator.userActivation && navigator.userActivation.isActive);
    } catch (e) {
      return false;
    }
  }

  function release() {
    if (released) return;
    released = true;
    var list = waiting;
    waiting = [];
    list.forEach(function (w) {
      try {
        var p = nativePlay.call(w.el);
        if (p && typeof p.then === "function") p.then(w.resolve, w.reject);
        else w.resolve();
      } catch (e) {
        w.reject(e);
      }
    });
  }

  proto.play = function () {
    if (released || requested()) return nativePlay.apply(this, arguments);
    var el = this;
    return new Promise(function (resolve, reject) {
      waiting.push({ el: el, resolve: resolve, reject: reject });
    });
  };

  proto.pause = function () {
    var el = this;
    if (!released) {
      waiting = waiting.filter(function (w) {
        if (w.el !== el) return true;
        try {
          w.reject(new DOMException("The play() request was interrupted by a call to pause().", "AbortError"));
        } catch (e) {}
        return false;
      });
    }
    return nativePause.apply(this, arguments);
  };

  document.addEventListener(
    "play",
    function (e) {
      var el = e.target;
      if (released || !el || typeof el.pause !== "function" || requested()) return;
      try {
        nativePause.call(el);
      } catch (err) {
        return;
      }
      waiting.push({ el: el, resolve: function () {}, reject: function () {} });
    },
    true
  );

  if (!released) {
    var QUIET_MS = 400;
    var SETTLE_MS = 2500;
    var lastBusy = performance.now();
    var watching = false;
    try {
      new PerformanceObserver(function (list) {
        var entries = list.getEntries();
        for (var i = 0; i < entries.length; i++) lastBusy = Math.max(lastBusy, entries[i].startTime + entries[i].duration);
      }).observe({ type: "longtask", buffered: true });
      watching = true;
    } catch (e) {}

    function onScreen(then) {
      var ask = window.__DRIFT__ && window.__DRIFT__.core && window.__DRIFT__.core.invoke;
      if (!ask) return then();
      (function again() {
        ask("plugin:page-bridge|window_shown", {}).then(function (shown) { if (shown !== false) then(); else setTimeout(again, 100); }, then);
      })();
    }

    function settle() {
      var loadedAt = performance.now();
      if (!watching) return void onScreen(release);
      (function check() {
        var now = performance.now();
        if (now - lastBusy >= QUIET_MS || now - loadedAt >= SETTLE_MS) onScreen(release);
        else setTimeout(check, 100);
      })();
    }
    if (document.readyState === "complete") settle();
    else window.addEventListener("load", settle, { once: true });
    setTimeout(release, HOLD_MS);
  }
})();
