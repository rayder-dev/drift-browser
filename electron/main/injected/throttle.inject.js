(function () {
  if (window.__driftThrottle) return;

  var level = 0;
  // Shortest interval a timer may actually run at, per level. Level 1 is
  // Chrome's own background clamp; level 2 is for a page that kept going
  // anyway. Index 0 is unused – level 0 forwards without touching anything.
  var FLOOR_MS = [0, 1000, 5000];
  // What requestAnimationFrame becomes at each level. A background tab is
  // not painting, so its animation callbacks are doing bookkeeping at frame
  // rate for a picture nobody is looking at.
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
    return nativeSetInterval.apply(window, [handler, floored(delay)].concat(args));
  };

  // Frames issued as timers while throttled. cancelAnimationFrame has to
  // know which of the two kinds of handle it was given, and the two id
  // spaces are unrelated numbers that can collide freely.
  var timerFrames = {};

  if (nativeRaf) {
    window.requestAnimationFrame = function (callback) {
      if (level === 0) return nativeRaf.call(window, callback);
      var handle = nativeSetTimeout.call(
        window,
        function () {
          delete timerFrames[handle];
          // The argument a frame callback is handed is a DOMHighResTimeStamp;
          // pages read it to work out how much time has passed, so it has to
          // be a real reading rather than zero.
          try {
            callback(performance.now());
          } catch (e) {
            // A throwing callback must not take the throttle down with it –
            // an unthrottled frame callback that throws is likewise the
            // page's own problem, not the scheduler's.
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

  // Rust can only `eval` into a tab's top frame, and this script runs in
  // every frame of the document – so without a hand-off the iframes carry
  // on unthrottled, which on an ad-heavy page is most of what was costing
  // the CPU in the first place. Each frame passes the level to its own
  // children, so one call at the top reaches the whole tree, cross-origin
  // frames included (a direct reach into those throws, a message does not).
  //
  // Nothing is trusted here that isn't already the page's: this script
  // lives in page context, so any script on the page can call `setLevel`
  // directly whatever this listener does. The message is a convenience for
  // reaching frames, not a boundary.
  var MESSAGE_KEY = '__driftThrottleLevel';

  function broadcast(value) {
    for (var i = 0; i < window.frames.length; i++) {
      try {
        var payload = {};
        payload[MESSAGE_KEY] = value;
        window.frames[i].postMessage(payload, '*');
      } catch (e) {
        // A frame that has gone away mid-walk, or refuses the post. The
        // next sweep says the same thing again.
      }
    }
  }

  window.addEventListener('message', function (event) {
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
    // Read back by nothing in the app; here because a page being slowed
    // down should be able to say so if anyone goes looking.
    getLevel: function () {
      return level;
    },
  };
})();
