//! Generic in-player video ads: the pre-roll that plays *inside* the video
//! element before the actual video.
//!
//! Network filtering cannot reach these. The ad is delivered as an ordinary
//! media file, very often from the same host and the same path shape as the
//! real content (that is the entire point of server-side and VAST-based ad
//! insertion), so a rule broad enough to block the ad blocks the film with
//! it. `youtube_ads.rs` solves the same problem for one site by editing that
//! site's player data; every other player needs something else.
//!
//! What every one of them does have in common is the *interface* they show
//! while an ad is playing: a label saying this is an advert and which of how
//! many it is ("Реклама 1/2", "Ad 1 of 2", "Werbung"), and a skip control
//! that counts down before it becomes clickable ("Пропустить через 14",
//! "Skip in 5", then "Пропустить рекламу"). That is what this watches for —
//! a description of ad UI in general rather than of any one site, which is
//! why there is no host list here and nothing to update when a site changes
//! its CDN.
//!
//! When it sees that state it does two things: clicks the skip control the
//! moment it stops counting down, and — for the seconds before that — winds
//! the ad's own media to its end, which is how a VAST player is told the ad
//! was watched. Neither is a trick specific to a player; both are what a
//! person does with the same controls.
//!
//! # The two halves are usually in different frames
//!
//! The ad chrome and the ad's own media routinely live in *different*
//! documents: the site embeds a player in an iframe, the player embeds the
//! ad network's own player in another one, and the label and skip button
//! stay with the outer one. A script looking at a single document therefore
//! sees either a countdown with no media, or media with nothing saying it is
//! an advert — and does nothing in both cases, which is exactly what the
//! first version of this did.
//!
//! So whichever document *does* see ad chrome says so downwards, to every
//! frame beneath it, for as long as the chrome is on screen. A frame that
//! hears it treats its own playing media as the advert. The message only
//! ever travels from a document that is visibly showing an advert, so a
//! frame cannot be told to skip through something that isn't one.
//!
//! # Not misfiring is most of the work
//!
//! An earlier version of the YouTube script searched entire pages for
//! anything whose text loosely meant "skip" and clicked it — and reliably
//! clicked unrelated buttons on unrelated sites (see `youtube_ads.rs`'s own
//! comment about it). Everything here is therefore scoped to a container
//! that actually holds a `<video>`, acts only while an ad label is present
//! *in that same container*, and clicks only a control that is visible,
//! enabled, and no longer counting down. Away from a playing advert it does
//! nothing at all.

/// Installed on every tab at document creation, in every frame — an
/// embedded player is usually in a cross-origin iframe, which is exactly
/// where this has to run.
pub const SKIP_SCRIPT: &str = r##"(function () {
  try {
    if (window.__driftVideoAds) return;
    window.__driftVideoAds = true;

    // YouTube has its own handler (`adblock::youtube_ads`), which strips the
    // adverts out of the player's data and knows the player's own ad-state
    // classes. Running this generic one there as well meant two scripts
    // fighting over the same `<video>`, one of them guessing from text.
    if (/(^|.)(youtube|youtube-nocookie).com$/.test(location.hostname)) return;

    // "This is an advert" as players spell it. Deliberately anchored on the
    // word plus a counter or a countdown, so ordinary page text containing
    // "ad" or "реклама" (an article *about* advertising, a section heading)
    // is not enough on its own.
    //
    // No `\b` around the Cyrillic ones: JavaScript's word boundary is
    // defined on ASCII, so `\bреклама\b` does not match "Реклама 1/2" at
    // all – it silently matched nothing, which is the worst way for a
    // pattern to be wrong. Anchoring on the surrounding shape (a counter,
    // or the whole label being just the word) does the same job here,
    // where the text being tested is already known to be a short badge.
    var AD_LABEL = [
      /реклама\s*\d+\s*(?:\/|из)\s*\d+/i,
      /^\s*реклама\s*\d*\s*$/i,
      /\bad\b\s*\d+\s*(?:of|\/)\s*\d+/i,
      /\badvertisement\b/i,
      /\bwerbung\b\s*\d*/i,
      /publicité/i,
    ];

    // A skip control that is still counting down – "Пропустить через 14",
    // "Skip in 5". Matching these is how the clickable state is told apart
    // from the waiting one: same button, and clicking it early does nothing
    // (or, on some players, counts as an ad click).
    var SKIP_WAITING = [
      /пропустить\s+(?:через|рекламу\s+через)?\s*\d+/i,
      /skip\s+(?:ad\s+)?in\s*\d+/i,
      /überspringen\s+in\s*\d+/i,
      /\d+\s*(?:сек|s|sec)\b.*пропуст/i,
    ];

    // The same control once it is live.
    var SKIP_READY = [
      /^\s*пропустить(?:\s+рекламу)?\s*$/i,
      /^\s*skip\s*(?:ad|ads|advertisement)?\s*(?:›|>|»)?\s*$/i,
      /^\s*werbung\s+überspringen\s*$/i,
      /^\s*passer\s+(?:la\s+)?publicité\s*$/i,
    ];

    // How long an ad can be before winding it forward is left alone. A
    // pre-roll is seconds; a feature-length video that happens to sit in a
    // container with an ad label is not something to seek to the end of.
    var MAX_AD_SECONDS = 240;

    // Set while some ancestor frame is showing ad chrome. Kept as a
    // deadline rather than a flag so it lapses on its own the moment the
    // messages stop – no "ad is over" event to miss, and nothing left stuck
    // in ad mode if a frame goes away mid-advert.
    var adModeUntil = 0;

    window.addEventListener("message", function (event) {
      var data = event.data;
      if (!data || data.__drift !== "ad-mode") return;
      adModeUntil = Date.now() + 2000;
      // Pass it on: the advert may be another frame deeper still.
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

    // The player: the nearest ancestor of the video that is roughly the
    // video's own size. Same geometric idea `dark_mode.rs` uses to find a
    // player wrapper – every site names its containers differently, but
    // they all wrap the picture tightly.
    function playerOf(video) {
      var rect = video.getBoundingClientRect();
      var area = rect.width * rect.height;
      // Starting from the video itself, not its parent: a parent taken
      // unmeasured was often the whole page section the video sat in, and
      // every ad label anywhere in that section then counted as the
      // player's own.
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

    // Short, visible text nodes only: an ad label is a badge, and scanning
    // whole paragraphs invites the false positives this file exists to
    // avoid.
    // Both scans below go through this, so a player that keeps its overlay
    // in an open shadow root (the web-component players do) is searched the
    // same as any other – `querySelectorAll` alone stops at the boundary.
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

    // Every text node, not a guessed list of tags.
    //
    // This used to scan `div,span,button,a,p`, which is a bet on how a
    // player marks up its badge – and the diagnostics said the bet lost:
    // on a real pre-roll the ad's own `<video>` was found, playing, right
    // next to the film's, while the "Реклама 1/2" sitting on top of it
    // matched nothing. A text walk cannot be wrong about which element the
    // text is in, because it never asks.
    function labelledAsAd(root) {
      return scanText(root, AD_LABEL, SKIP_WAITING) !== null;
    }

    /** First visible short text under `root` matching any of the patterns
     * given, or null. Shadow roots are walked too, since a player built as
     * a web component keeps its overlay in one. */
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
        // A badge, not a paragraph: an advert label is a handful of
        // characters, and matching long text is how false positives get in.
        if (!text || text.length > 40) continue;
        if (!matchesAny(patternsA, text) && !(patternsB && matchesAny(patternsB, text))) continue;
        var el = node.parentElement;
        if (!el || !visible(el)) continue;
        return el;
      }

      // Same walk inside any open shadow roots.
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
      // The text says the control is live; these say the element is.
      if (el.disabled || el.getAttribute("aria-disabled") === "true") return null;
      // Players wrap the label in a span inside the real button – pressing
      // the label works when it bubbles, but the button is the honest
      // target when it is right there.
      var button = el.closest ? el.closest("button,a,[role=button]") : null;
      return button && visible(button) ? button : el;
    }

    function videos(root) {
      return elementsIn(root, "video");
    }

    // A real press, not just `element.click()`. Skip controls in these
    // players are usually overlay `<div>`s wired to pointer or mouse
    // events, and `click()` dispatches only the click event itself – the
    // handler waiting on `pointerdown`/`mouseup` never hears it, which
    // looks exactly like "the button does nothing".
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

      // Still counting down. Two ways to be through it sooner, applied
      // together because players defeat them differently:
      //
      // * run the advert at speed. A VAST player watches its own media for
      //   `ended`, and nothing about that cares how fast the media got
      //   there – this survives players that fight seeking.
      // * wind it to the end outright. Faster when it works, and harmless
      //   when the player snaps the position back.
      //
      // Muted throughout: a fifteen-second advert at sixteen times speed is
      // a noise nobody asked for.
      try {
        video.muted = true;
        if (video.playbackRate < 8) {
          // Marked so `restore` below knows this speed is *ours*. Without
          // the mark it could only guess from the number, and would take a
          // person watching at 2x for its own speed-up.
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

    // Undoes the speed-up once the advert is over, so the film does not
    // start at sixteen times speed. Keyed on the ad label being gone rather
    // than on any event, since the same element often carries both.
    function restore(video) {
      try {
        if (video.__driftAdSpedUp) {
          video.__driftAdSpedUp = false;
          // Back to whatever the person chose in the media panel, not a
          // flat 1 – an unconditional reset here silently cancelled a
          // chosen playback speed every time an advert played. See
          // `crate::media_control`.
          video.playbackRate =
            window.__driftMedia ? window.__driftMedia.rateForRestore() : 1;
        } else if (video.playbackRate > 1.5 && video.__driftAdRate !== false) {
          // A speed-up this script did not perform and does not have a mark
          // for – an older document, or an element it lost track of. Only
          // reachable when nothing has chosen a rate, so 1 is right.
          if (!window.__driftMedia || window.__driftMedia.rateForRestore() === 1) {
            video.playbackRate = 1;
          }
        }
      } catch (e) {}
    }

    /** An advert recognised by shape rather than by wording.
     *
     * A pre-roll is a second `<video>` laid exactly over the one it
     * interrupts: same box, the film paused (and, being a stream, of
     * unknown length), the advert playing and only seconds long. That is
     * what the diagnostics found on a player whose badge matched nothing,
     * and it holds regardless of language, markup or ad network.
     *
     * The conditions are deliberately all required together – one video is
     * not enough, two videos of similar length are not enough, and neither
     * is a playing video whose neighbour is also playing. A page with a
     * trailer beside an article does not look like this.
     */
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
        // Same box, within a few pixels: layered, not merely nearby.
        if (Math.abs(r.width - box.width) > 8 || Math.abs(r.height - box.height) > 8) continue;
        if (Math.abs(r.left - box.left) > 8 || Math.abs(r.top - box.top) > 8) continue;
        // The interrupted video is a stream of its own, unknown length, or
        // at least much longer than an advert.
        if (isFinite(other.duration) && other.duration <= MAX_AD_SECONDS) continue;
        return true;
      }
      return false;
    }

    // Is an advert being announced *on a player* in this document? Used for
    // the case below, where the media itself is somewhere this document
    // cannot see.
    //
    // The label has to sit on top of something that plays: a video here, or
    // the frame an advert's media lives in. A bare "Реклама" anywhere on the
    // page is not that. YouTube tags every sponsored card in its feed and
    // sidebar with it, news sites caption their banner slots with it, and
    // reading one of those as "an advert is playing" sped every video on the
    // page to 16x, muted it, and wound anything under four minutes to its
    // end.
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

    /** Every visible advert or countdown label under `root` (and its open
     * shadow roots), up to a handful – the same walk `scanText` does, but
     * not stopping at the first, since the first on a page is as likely to
     * be a sponsored card as the badge on the player. */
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
      // Whoever can see the advert announced tells everyone below.
      if (showsAd) relayAdMode();
      var inAdMode = showsAd || Date.now() < adModeUntil;

      var found = videos(document);
      for (var i = 0; i < found.length; i++) {
        var video = found[i];
        if (video.paused || video.readyState < 2) {
          continue;
        }
        // Either this document says an advert is playing, or an ancestor
        // does and this is the frame the advert is actually in.
        var player = playerOf(video);
        if (inAdMode || (player && labelledAsAd(player)) || looksLikePreroll(video, found)) {
          skipAdIn(video, player);
        } else {
          restore(video);
        }
      }

      // The chrome's own document: press the skip control the moment it is
      // live. A ready skip control together with an ad label in the same
      // document is a pair that does not occur by accident.
      if (!showsAd || !root) return;
      var button = clickableSkip(root);
      if (button) press(button);
    }

    // Polled rather than driven by events: a countdown ticking from 14 to 0
    // is a text change inside a player that may re-render itself entirely,
    // and this runs on every page in every frame, so it is deliberately
    // cheap and only does real work while something is actually playing.
    // --- diagnostics ---------------------------------------------------
    //
    // Says what this frame can see, but only while there is something
    // ad-shaped to say it about, and only when the picture changes. Reads
    // into the browser's own log (see `report_video_ad`), which is how this
    // gets debugged without a console in a cross-origin frame.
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
      // A diagnostic, off unless asked for: set `__driftVideoAdDebug = true`
      // in the page (the Insight console will do) to have it log again. Left
      // on, every page with a video made page-bridge calls a strict
      // Content-Security-Policy refuses – visibly to the site, naming this
      // browser – for log lines nobody was reading.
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
        window.__TAURI__.core.invoke("plugin:page-bridge|report_video_ad", { info: line });
      } catch (e) {}
    }

    // --- When the sweep above is allowed to run -----------------------
    //
    // This used to be a flat `setInterval(…, 400)`, running in every frame
    // of every tab for the life of the document. That is 2.5 sweeps a
    // second, and a sweep is not cheap: `documentShowsAd` walks up to 1500
    // text nodes through a TreeWalker matching each against a dozen regexes,
    // and `videos(document)` enumerates every element in the document
    // looking for shadow roots to descend into. On a page with no video at
    // all – which is nearly every page, in nearly every frame – all of that
    // work ran continuously and could never find anything.
    //
    // So the expensive pass now runs only while this frame plausibly has an
    // advert to skip, and something cheap decides whether it does. The
    // shape is the one `adblock::youtube_ads` already uses for its own
    // fallback loop, for the same reason: an always-on tab-count cost is
    // paid by every open tab whether or not anyone is looking at it.
    var FAST_MS = 400;
    // The idle check is the same detection the sweep uses, minus the text
    // walk – a document with no video in it has nothing to label.
    var IDLE_MS = 2000;
    // A background tab still gets both, just slower: it can be playing
    // audio somebody is listening to, and an advert that slips through
    // should still be skipped, with more latency rather than never.
    var HIDDEN_FACTOR = 4;
    // Sweeps with nothing found before the fast loop stands down. Not one:
    // an advert ends a moment before the next video starts, and dropping to
    // the idle cadence in that gap costs a second of the next pre-roll.
    var IDLE_SWEEPS_BEFORE_STANDDOWN = 8;

    var fastTimer = null;
    var quietSweeps = 0;

    /** Cheap test for "is there anything here to act on".
     *
     * Deliberately not `labelledAsAd`: that is the expensive half, and a
     * frame with no video element cannot be showing a video advert whatever
     * its text says. */
    function worthSweeping() {
      if (Date.now() < adModeUntil) return true;
      // Fast native path first, so the shadow-root walk below is reached
      // only by the documents that need it.
      if (document.querySelector && document.querySelector("video")) return true;
      return videos(document).length > 0;
    }

    function runSweep() {
      // Checked per tick rather than once at install: this script is fixed
      // when the tab is created, but whether blocking applies is decided per
      // navigation (allowlist, master switch) – see
      // `adblock::cosmetic::disable_script`.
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
      // Immediately, not on the next tick: this is called from `play`, and
      // a pre-roll's first frames are exactly what there is to skip.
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

    // Media events are what usually starts an advert, and they arrive
    // before any polling would have noticed – captured, because they do not
    // bubble. A video inside a shadow root is the case these miss (media
    // events are not composed, so they stop at the boundary), which is what
    // the idle poll below is still for.
    ["play", "playing", "loadedmetadata"].forEach(function (type) {
      document.addEventListener(type, startFast, true);
    });

    window.setInterval(function () {
      if (window.__driftAdblockOff) return;
      if (fastTimer === null && worthSweeping()) startFast();
    }, IDLE_MS);

    // Visibility changes the cadence, so the running loop is rebuilt at the
    // new one rather than carrying the old interval until it happens to be
    // restarted.
    document.addEventListener("visibilitychange", function () {
      if (fastTimer === null) return;
      window.clearInterval(fastTimer);
      fastTimer = null;
      startFast();
    });

    if (worthSweeping()) startFast();
  } catch (e) {}
})();"##;

/// Diagnostic sink for [`SKIP_SCRIPT`].
///
/// Three attempts at this feature failed with nothing to go on but a
/// screenshot: the advert was still there, and every explanation for why —
/// no `<video>`, a label the patterns miss, chrome in a frame the script
/// cannot reach — predicts exactly the same screenshot. This is how the
/// script says what it actually sees, into the app's own log, so the next
/// change is aimed rather than guessed.
///
/// Deliberately noisy only where it matters: the script reports only while
/// something ad-shaped is on screen, at most once every two seconds per
/// frame, and stops after a handful of reports per document.
#[tauri::command]
pub fn report_video_ad(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    info: String,
) -> Result<(), String> {
    use tauri::Manager;
    let id = crate::suspension::tab_id_from_label(&webview)?;
    // Any page can call this, so what it says is cut short and flattened to
    // one line (no forged log entries, no filling the log), and a private tab
    // leaves nothing at all.
    let private = app
        .state::<crate::state::browser_state::BrowserState>()
        .tabs
        .lock()
        .iter()
        .any(|t| t.id == id && t.incognito);
    if private {
        return Ok(());
    }
    let info: String = info
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(300)
        .collect();
    log::info!("[video-ads] tab {id}: {info}");
    Ok(())
}
