(function () {
  if (window.__driftThrottle) return;

  var level = 0;
  var FLOOR_MS = [0, 1000, 5000];
  var FRAME_MS = [0, 500, 2000];

  var nativeSetTimeout = window.setTimeout;
  var nativeSetInterval = window.setInterval;
  var nativeClearTimeout = window.clearTimeout;
  var nativeRaf = window.requestAnimationFrame;
  var nativeCancelRaf = window.cancelAnimationFrame;

  function floored(delay) {
    var ms = Number(delay) || 0;
    if (level === 0) return ms;
    return Math.max(ms, FLOOR_MS[level] || 0);
  }

  window.setTimeout = function (handler, delay) {
    var args = Array.prototype.slice.call(arguments, 2);
    return nativeSetTimeout.apply(window, [handler, floored(delay)].concat(args));
  };
  window.setInterval = function (handler, delay) {
    var args = Array.prototype.slice.call(arguments, 2);
    if (typeof handler !== 'function') {
      return nativeSetInterval.apply(window, [handler, floored(delay)].concat(args));
    }
    var last = 0;
    var wrapped = function () {
      if (level !== 0) {
        var now = performance.now();
        if (now - last < (FLOOR_MS[level] || 0)) return undefined;
        last = now;
      } else {
        last = performance.now();
      }
      return handler.apply(this, arguments);
    };
    return nativeSetInterval.apply(window, [wrapped, Number(delay) || 0].concat(args));
  };

  var timerFrames = {};

  if (nativeRaf) {
    window.requestAnimationFrame = function (callback) {
      if (level === 0) return nativeRaf.call(window, callback);
      var handle = nativeSetTimeout.call(
        window,
        function () {
          delete timerFrames[handle];
          try {
            callback(performance.now());
          } catch (e) {
          }
        },
        FRAME_MS[level] || 0
      );
      timerFrames[handle] = true;
      return handle;
    };
  }
  if (nativeCancelRaf) {
    window.cancelAnimationFrame = function (handle) {
      if (timerFrames[handle]) {
        delete timerFrames[handle];
        nativeClearTimeout.call(window, handle);
        return;
      }
      return nativeCancelRaf.call(window, handle);
    };
  }

  var MESSAGE_KEY = '__driftThrottleLevel';

  function broadcast(value) {
    for (var i = 0; i < window.frames.length; i++) {
      try {
        var payload = {};
        payload[MESSAGE_KEY] = value;
        window.frames[i].postMessage(payload, '*');
      } catch (e) {
      }
    }
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent || window.parent === window) return;
    if (!event.data || typeof event.data !== 'object') return;
    if (!Object.prototype.hasOwnProperty.call(event.data, MESSAGE_KEY)) return;
    window.__driftThrottle.setLevel(event.data[MESSAGE_KEY]);
  });

  window.__driftThrottle = {
    setLevel: function (next) {
      var value = Number(next) || 0;
      level = value < 0 ? 0 : value > 2 ? 2 : value;
      broadcast(level);
      return level;
    },
    getLevel: function () {
      return level;
    },
  };
})();
