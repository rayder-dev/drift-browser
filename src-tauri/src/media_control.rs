//! Playback speed and volume, per tab.
//!
//! Both are per-*element* properties in the page (`video.playbackRate`,
//! `video.volume`), so unlike muting — which WebView2 does for the whole
//! webview through `SetIsMuted`, see `commands::media::set_tab_muted` —
//! there is no engine-level switch to throw. It has to be script, and the
//! script has to keep working as the page swaps players in and out.
//!
//! ## Applied on arrival, not once
//!
//! A player is rarely in the document at load: it is built by the site's own
//! JavaScript, often after a click, and replaced outright between videos.
//! Setting the rate once at page load reaches nothing on most sites and
//! stops working on the rest at the next video. So the script watches for
//! media elements appearing — a `MutationObserver` over the whole document,
//! plus a capturing `play`/`loadedmetadata` listener, which between them
//! catch an element inserted anywhere and one that existed but had no source
//! yet.
//!
//! Volume also has to be *re-*applied rather than merely set: players
//! routinely write `video.volume = 1` when they load a new source, which
//! would silently undo a setting the person chose. The `volumechange`
//! listener puts it back, guarded so that our own write does not
//! re-trigger it.
//!
//! ## The one real conflict: the ad-skipper
//!
//! `adblock::video_ads` fast-forwards pre-rolls by setting `playbackRate` to
//! 16 and restoring it afterwards. Its restore used to be an unconditional
//! `playbackRate = 1`, which would have quietly cancelled a chosen speed
//! every time an advert played — the kind of interaction that makes a
//! feature look broken at random. That module now marks the element it sped
//! up and asks this one what the rate should return to, so the two no longer
//! fight over the same property.
//!
//! ## Where the values live
//!
//! In `BrowserState`, keyed by tab id, the same shape `zoom_factors` uses
//! and for the same reason: a navigation builds a new document and a
//! suspension destroys the whole webview, and the setting has to survive
//! both. `commands::media::apply_media_settings` re-pushes them on every
//! page load.

/// Installed in every tab. Inert until Rust pushes a value into it, so the
/// common case — no chosen rate, no chosen volume — costs one object and no
/// observers.
pub const CONTROL_SCRIPT: &str = r##"(function () {
  if (window.__driftMedia) return;

  // null means "whatever the page wants"; a number means the person chose.
  var rate = null;
  var volume = null;
  var observing = false;
  // Set while this script is the one writing, so the `volumechange` handler
  // can tell the person's own change from its own correction.
  var applying = false;

  function media() {
    try {
      return document.querySelectorAll('video, audio');
    } catch (e) {
      return [];
    }
  }

  function applyTo(element) {
    if (!element) return;
    try {
      // `adblock::video_ads` marks an element while it is winding an advert
      // forward at 16x. Re-asserting the chosen speed here would cancel that
      // on the spot – the `ratechange` its own write fires arrives straight
      // back in this function – so pre-rolls would stop being skipped for
      // anybody who had picked a speed. It restores the chosen rate itself
      // once the advert is over, through `rateForRestore` below.
      if (rate !== null && !element.__driftAdSpedUp && element.playbackRate !== rate) {
        element.playbackRate = rate;
      }
      if (volume !== null && Math.abs(element.volume - volume) > 0.001) {
        applying = true;
        element.volume = volume;
        applying = false;
      }
    } catch (e) { /* an element mid-teardown throws; the next one still gets it */ }
  }

  function applyAll() {
    var elements = media();
    for (var i = 0; i < elements.length; i++) applyTo(elements[i]);
  }

  // One pass per frame, however many mutations arrive.
  //
  // The observer below watches the whole document subtree, so its callback
  // runs for *every* DOM change the page makes – and `applyAll` walks the
  // document for media elements each time. On a feed-style page that mutates
  // continuously that was a full querySelectorAll per mutation, all of it to
  // re-assert a value that had not changed. Batching to one pass per frame
  // is indistinguishable to the viewer (a player cannot be built and start
  // playing inside a single frame without also firing one of the events
  // below) and collapses a mutation storm into a single walk. Same fix, and
  // the same reasoning, as the audio check in `suspension::SUSPENSION_SCRIPT`.
  var applyQueued = false;
  function queueApplyAll() {
    if (applyQueued) return;
    applyQueued = true;
    var run = function () {
      applyQueued = false;
      applyAll();
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(run);
    } else {
      setTimeout(run, 100);
    }
  }

  // Clearing a choice has to actively put the element back to normal, not
  // merely stop enforcing the old value.
  //
  // This is what made "set 0.75x, then press 1x" appear to do nothing: 1x is
  // stored as "no choice" (see commands::media::set_tab_playback_rate), so
  // the clear arrived here as `setRate(null)`, which set `rate = null` and
  // called `applyAll` – and `applyTo` writes nothing while `rate` is null.
  // The stored preference was gone and the UI showed 1x, but the video was
  // still playing at 0.75 because nobody had ever written that back. Volume
  // had exactly the same hole.
  //
  // One write, not an enforced value: after this the page is free to set its
  // own rate/volume again, which is precisely what "no choice" should mean.
  function resetAll(property, neutral) {
    var elements = media();
    for (var i = 0; i < elements.length; i++) {
      var element = elements[i];
      try {
        // Never while the ad-skipper is winding a pre-roll forward – that is
        // its 16x, not a stale choice of ours, and it restores the element
        // itself through `rateForRestore`.
        if (property === 'playbackRate' && element.__driftAdSpedUp) continue;
        if (Math.abs(element[property] - neutral) < 0.001) continue;
        applying = true;
        element[property] = neutral;
        applying = false;
      } catch (e) { /* an element mid-teardown throws; the next one still gets it */ }
    }
  }

  function startObserving() {
    if (observing || !document.documentElement) return;
    observing = true;

    // Players are built by the site's script, long after load, and replaced
    // between videos – so this watches rather than sweeping once.
    try {
      new MutationObserver(queueApplyAll).observe(document.documentElement, {
        childList: true,
        subtree: true
      });
    } catch (e) { /* without the observer the listeners below still fire */ }

    // Capturing, because these events do not bubble: an element that
    // existed before the observer, or that only became playable now, is
    // caught here.
    ['play', 'loadedmetadata', 'ratechange'].forEach(function (type) {
      document.addEventListener(type, function (event) { applyTo(event.target); }, true);
    });

    // Players write `volume = 1` on every new source, which would silently
    // undo the chosen level. Guarded against our own write, or this would
    // loop.
    document.addEventListener('volumechange', function (event) {
      if (applying || volume === null) return;
      applyTo(event.target);
    }, true);
  }

  Object.defineProperty(window, '__driftMedia', {
    value: Object.freeze({
      setRate: function (value) {
        var next = typeof value === 'number' && value > 0 ? value : null;
        var cleared = rate !== null && next === null;
        rate = next;
        startObserving();
        if (cleared) resetAll('playbackRate', 1);
        applyAll();
      },
      setVolume: function (value) {
        var next =
          typeof value === 'number' && value >= 0 && value <= 1 ? value : null;
        var cleared = volume !== null && next === null;
        volume = next;
        startObserving();
        if (cleared) resetAll('volume', 1);
        applyAll();
      },
      /// What `adblock::video_ads` restores an element to once its advert is
      /// over – the chosen speed if there is one, otherwise ordinary speed.
      rateForRestore: function () {
        return rate === null ? 1 : rate;
      }
    }),
    writable: false,
    enumerable: false,
    configurable: false
  });
})();
"##;
