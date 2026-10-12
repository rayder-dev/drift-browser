//! Stops pages playing sound at you before you have asked for anything.
//!
//! # What is blocked, and what deliberately is not
//!
//! Only media that would make *noise* without a gesture. Muted video is left
//! alone: silent background loops are a layout element on a large share of
//! the web — hero videos, product shots, animated headers — and blocking
//! those breaks pages while solving nothing anybody complained about. The
//! thing worth stopping is the tab that starts talking.
//!
//! # Both routes into playback
//!
//! A page can start media two ways, and covering one of them is covering
//! neither:
//!
//! * `element.play()`, which is intercepted below. The rejection is a real
//!   `NotAllowedError`, the same one Chromium's own autoplay policy throws,
//!   so a site's existing `catch` — usually "show the play button" — runs the
//!   path it was already written for rather than an unhandled rejection.
//! * the `autoplay` attribute, which never calls `play()` at all. Handled by
//!   sweeping the document and by watching for nodes added later, since the
//!   markup that carries it is routinely injected by script well after load.
//!
//! # Why a gesture lifts it
//!
//! The rule is not "this site may never play", it is "not before you have
//! touched the page". Once a click or a keypress lands, the person is
//! plainly interacting, and every later `play()` goes through untouched —
//! including the one their own click just triggered. A per-site `Allow` in
//! site permissions skips the wait entirely.
//!
//! # The browser's own controls are a gesture too
//!
//! A click lands on the *page* or it does not, and several of this browser's
//! own features start playback from the chrome instead: the media panel's
//! play button, the media keys on a keyboard, and Picture-in-Picture, which
//! builds a mirrored `<video autoplay>`. None of those touch the page, so
//! none of them set the flag — and blocking them turned "stop pages making
//! noise at me" into "the play button does nothing", silently, because the
//! rejection those call sites get is deliberately swallowed.
//!
//! `window.__driftAutoplay.allow()` is how Rust says the person acted. It is
//! called immediately before any of those scripts run. A page could call it
//! too; that is accepted rather than fought, because this is a feature about
//! annoyance rather than security, and a site determined to autoplay has
//! easier ways than looking for this.

/// `__BLOCK__` is replaced with the tab's starting policy; per-origin
/// decisions arrive afterwards through `window.__driftAutoplay.setBlocked`
/// (see `commands::tabs`'s page-load handler).
const TEMPLATE: &str = r##"(function () {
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
})();"##;

/// The script a tab is created with. `initial_blocked` is the global setting;
/// the per-site decision replaces it on every page load.
pub fn script(initial_blocked: bool) -> String {
    TEMPLATE.replace("__BLOCK__", if initial_blocked { "true" } else { "false" })
}

/// Tells a tab's script that the person acted, even though the click landed
/// in the browser's chrome rather than on the page. Prefixed to every script
/// this browser uses to start playback — see the module doc.
pub fn allow_call() -> &'static str {
    "window.__driftAutoplay && window.__driftAutoplay.allow();"
}

/// A call to push a per-origin decision into a tab that is already running.
pub fn set_blocked_call(blocked: bool) -> String {
    format!(
        "window.__driftAutoplay && window.__driftAutoplay.setBlocked({})",
        if blocked { "true" } else { "false" }
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_placeholder_is_substituted() {
        assert!(script(true).contains("var blocked = true;"));
        assert!(script(false).contains("var blocked = false;"));
        assert!(!script(true).contains("__BLOCK__"));
    }

    /// Both routes into playback have to be covered — intercepting `play()`
    /// alone leaves the `autoplay` attribute, which never calls it.
    #[test]
    fn both_playback_routes_are_handled() {
        let source = script(true);
        assert!(source.contains("HTMLMediaElement.prototype.play"));
        assert!(source.contains("removeAttribute(\"autoplay\")"));
        assert!(source.contains("MutationObserver"));
    }

    /// The rejection a site sees has to be the one it already handles.
    #[test]
    fn the_rejection_matches_the_platform_one() {
        assert!(script(true).contains("NotAllowedError"));
    }

    #[test]
    fn the_update_call_carries_the_decision() {
        assert!(set_blocked_call(true).ends_with("setBlocked(true)"));
        assert!(set_blocked_call(false).ends_with("setBlocked(false)"));
    }

    /// The escape the browser's own play paths depend on. Without it the
    /// media panel, the media keys and Picture-in-Picture all silently stop
    /// working whenever the page itself has not been clicked.
    #[test]
    fn the_browser_can_declare_a_gesture() {
        let source = script(true);
        assert!(source.contains("allow: function ()"));
        assert!(source.contains("gestured = true;"));
        assert!(
            allow_call().contains("__driftAutoplay.allow()"),
            "the call Rust makes has to name the hook the script exposes"
        );
    }
}
