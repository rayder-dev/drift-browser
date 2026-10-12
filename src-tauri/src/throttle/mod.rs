//! Per-tab CPU/RAM budgets with automatic throttling.
//!
//! Suspension (`crate::suspension`) is the blunt end of the same problem:
//! it tears a tab's webview down entirely, which costs the page's live
//! state and a reload to come back from. That is the right answer for a tab
//! nobody has touched in twenty minutes and the wrong one for a tab the user
//! is switching back to every minute — which is precisely the tab most
//! likely to be burning CPU in the meantime.
//!
//! So this is the graduated middle: a background tab that goes over its
//! budget has its own timers slowed down, one step at a time, and gets them
//! back the moment it settles or the user returns to it. Nothing is
//! destroyed and nothing has to reload.
//!
//! What "throttling" can mean here is set by what a browser actually has
//! authority over. There is no quota to hand a renderer process — Chromium
//! does not take one — so the lever is the page's own scheduling primitives:
//! `setTimeout`, `setInterval` and `requestAnimationFrame`, patched inside
//! the page by `THROTTLE_SCRIPT` and driven from Rust by
//! `commands::throttle`'s sweep. A page that spins in a `while` loop is
//! beyond reach of this, and beyond the reach of Chrome's equivalent too.
//!
//! Audio is the deliberate exception. A tab making sound is doing the thing
//! it was left open to do, and a throttled media player stutters and stalls
//! — so an audible tab is exempt unless a rule for that site says
//! otherwise. See `policy::BudgetRule::throttle_with_audio`.

pub mod policy;

use tauri::{AppHandle, Manager};

use crate::state::browser_state::BrowserState;
use crate::state::tab_state::tab_webview_label;

/// Registered as an `initialization_script` on every tab webview (see
/// `commands::tabs::attach_tab_webview`), so the hooks are in place before
/// the page's own scripts run and before any timer it starts.
///
/// Installs permanent wrappers around the page's scheduling functions that
/// consult a level set from Rust via `window.__driftThrottle.setLevel(n)`.
/// Permanent, rather than swapped in and out as the level changes, because
/// a page is free to capture `window.setTimeout` into a local at load time:
/// anything that did so would keep calling the unthrottled original for the
/// rest of the document's life, and a page that caches its timer functions
/// is exactly the kind of page this exists for. At level 0 the wrappers
/// forward their arguments untouched, so a tab that is never throttled pays
/// one extra function call per timer and nothing else.
pub const THROTTLE_SCRIPT: &str = r#"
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
"#;

/// Pushes `level` into a tab's page, if it has a live webview.
///
/// Fire and forget, like every other `eval` in this app: a tab whose webview
/// is mid-teardown, suspended, or showing a document that never ran the
/// script has nothing to set, and the next sweep will say the same thing
/// again anyway.
pub fn apply_level(app: &AppHandle, id: &str, level: u8) {
    if let Some(webview) = app.get_webview(&tab_webview_label(id)) {
        let _ = webview.eval(format!(
            "window.__driftThrottle && window.__driftThrottle.setLevel({level})"
        ));
    }
}

/// The level a tab is currently held at — 0 for anything not throttled.
pub fn level_of(state: &BrowserState, id: &str) -> u8 {
    state.throttle_levels.lock().get(id).copied().unwrap_or(0)
}

/// Releases a tab back to full speed, both in Rust and in the page.
///
/// Called when a tab becomes the active one, rather than waiting for the
/// next sweep to notice: the whole point of throttling only background tabs
/// is that switching to one gets you a responsive page, and up to a sweep
/// interval of clamped timers is exactly the lag the user would blame the
/// browser for.
pub fn release(app: &AppHandle, id: &str) {
    let was = app
        .state::<BrowserState>()
        .throttle_levels
        .lock()
        .remove(id)
        .unwrap_or(0);
    if was > 0 {
        apply_level(app, id, 0);
        crate::commands::throttle::emit_level(app, id, 0);
    }
}

/// Re-pushes a tab's level after a navigation.
///
/// A new document is a new copy of `THROTTLE_SCRIPT` with `level` back at 0,
/// so without this a throttled background tab could shed its throttle simply
/// by navigating — which a background tab that spins on timers is quite
/// capable of doing on its own.
pub fn reapply_after_load(app: &AppHandle, id: &str) {
    let level = level_of(&app.state::<BrowserState>(), id);
    if level > 0 {
        apply_level(app, id, level);
    }
}
