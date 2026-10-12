//! Drift's own Picture-in-Picture window.
//!
//! Uses the **Document** Picture-in-Picture API rather than
//! `video.requestPictureInPicture()`. The difference matters: element PiP
//! hands the video to the engine, which then draws its *own* floating window
//! and its own controls — including a settings gear wired to the underlying
//! engine vendor's settings page, which does not exist in this browser and
//! opened a dead, foreign-branded window. Document PiP instead gives us an
//! empty window we fill ourselves, so every control in it is one of ours and
//! there is nothing in it that can point outside the app.
//!
//! Two ways in, one window out:
//!
//! * the toolbar button (`commands::media::request_picture_in_picture`,
//!   which evals [`TRIGGER_SCRIPT`]), and
//! * the page's own Picture-in-Picture control — [`INSTALL_SCRIPT`] replaces
//!   `HTMLVideoElement.prototype.requestPictureInPicture` so a site's player
//!   opens this window too. Without that, YouTube's own button gave the
//!   engine's window and Drift's gave ours, which is two different players
//!   for the same thing.
//!
//! # One window, two ways of filling it
//!
//! When the video is reachable from the page's own document, the element is
//! *moved* into the window rather than copied — a copy would be a second
//! decode of the same stream, out of sync with the first, and would lose the
//! page's own player state. A placeholder of the same size holds its place in
//! the page so the layout doesn't collapse, and the element is moved back
//! when the window closes.
//!
//! When it isn't — an embedded player, which is how most film and TV sites
//! are built — none of that is possible: a cross-origin document cannot be
//! touched from the page above it. The frame is *mirrored* instead. Drift's
//! scripts run inside that frame too, so the frame captures its own video
//! (`captureStream`) and hands the track up: directly if the engine allows a
//! `MediaStreamTrack` across the boundary, otherwise over a local
//! `RTCPeerConnection` between the two documents. The window then shows a
//! video element fed by that track, and its controls drive the frame's player
//! by message. Sound is deliberately left with the original element — it is
//! still playing down in the tab, and mirroring the audio too would double
//! it.
//!
//! Mirroring is what makes the window the same window everywhere. The obvious
//! alternative — moving the `<iframe>` itself — was tried and abandoned: the
//! engine re-creates a frame's browsing context when it changes documents, so
//! the embedded player reloads, and the signed, single-use URLs these players
//! are served from answer that second request with a 404.
//!
//! The window itself is built by `commands::tabs::build_pip_window`: small,
//! undecorated and always on top — which is why the chrome (title, drag
//! strip, close button) is drawn here rather than left to the system.
//!
//! There is deliberately **no** fallback to the engine's own window. It used
//! to be one: an older runtime without Document PiP, a video inside a
//! cross-origin frame, or any failure of our own machinery would open the
//! native player instead. That window is foreign-branded and carries a
//! settings gear pointing at an engine vendor's page that does not exist in
//! this browser, so two different players could show up for the same video
//! depending on which route was taken. Now the only Picture-in-Picture in the
//! app is the one built here; where it cannot work, there is none.
//!
//! Keeping it away takes more than not calling it: the engine offers native
//! PiP from its own video context menu and from the Auto Picture-in-Picture
//! path, neither of which goes through any script. Both are governed by the
//! element's `disablepictureinpicture` attribute, so [`SUPPRESS_SCRIPT`] sets
//! it on every video in every frame — while masking the change from page
//! script, so a site's own PiP button stays visible and lands in the override
//! below.

/// Installed on every tab at document creation, in every frame. In the top
/// document it defines `window.__driftPip` and points the platform's own PiP
/// entry point at it; in a frame it installs the agent the mirror route talks
/// to.
///
/// ES5-flavoured for the same reason as the other injected scripts here: it
/// runs in whatever page the user is on, and has no build step of its own.
///
/// The palette is the app's own dark theme from `styles/theme.css`, copied
/// rather than referenced: the engine hands over an empty document that
/// shares no stylesheet with the browser UI. Icons are the same Lucide set
/// the toolbar uses, inlined as paths for the same reason.
pub const INSTALL_SCRIPT: &str = r##"(function () {
  try {
    // Runs everywhere, before anything else and regardless of what the rest
    // of this script can do here: the engine's own window must not appear
    // even in the places Drift's cannot be built.
    if (window.__driftPipSuppress) window.__driftPipSuppress();

    // Claimed here, in the opening statements, because it is handed out
    // exactly once and this script is registered to be the one caller – see
    // `crate::webrtc`. Mirroring signals between two documents on this very
    // machine, with no ICE servers configured, so every candidate it can
    // ever produce is `typ host`: with the leak filter applied these
    // connections would never gather a usable candidate and mirroring would
    // fail outright whenever the user had that setting on. `exemptRtc` is
    // null when the filter isn't present (nothing to opt out of) or if
    // something claimed it first, and every call site below tolerates that.
    var exemptRtc =
      window.__driftWebrtc && window.__driftWebrtc.claimExempt
        ? window.__driftWebrtc.claimExempt()
        : null;

    // Everything either side watches to know the player's state. Declared
    // before the branch below because both sides use it – the frame agent
    // would otherwise read it unassigned.
    var STATE_EVENTS = ["play", "pause", "timeupdate", "durationchange", "volumechange"];

    // Closed shadow roots are invisible from outside – `element.shadowRoot`
    // is null for them – and some players build exactly that around their
    // `<video>`, which made the page look video-less to every search below.
    // This script runs before any page script, so it can keep a note of each
    // closed root as it is made. Weakly: a component torn down by the page
    // must not be kept alive by the note.
    if (!window.__driftClosedRoots && window.Element && Element.prototype.attachShadow) {
      var closedRoots = [];
      window.__driftClosedRoots = closedRoots;
      var nativeAttachShadow = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function (init) {
        var root = nativeAttachShadow.apply(this, arguments);
        try {
          if (init && init.mode === "closed" && typeof WeakRef === "function") {
            if (closedRoots.length > 256) {
              for (var k = closedRoots.length - 1; k >= 0; k--) {
                if (!closedRoots[k].deref()) closedRoots.splice(k, 1);
              }
            }
            closedRoots.push(new WeakRef(root));
          }
        } catch (e) {}
        return root;
      };
    }

    // Finding the video is the one part that has to work the same in every
    // player there is, so it is deliberately blunt: gather every video in
    // the document *including* the ones players hide inside shadow roots
    // (JW Player, Video.js and the rest of the web-component crowd – open
    // ones by walking, closed ones from the note above), then take the
    // biggest one that is actually playing. Size is what separates the film
    // from the trailer strip and the advert next to it; "playing" is what
    // separates it from the six paused previews around it.
    function walk(root, selector, out) {
      if (!root || !root.querySelectorAll) return out;
      var found = root.querySelectorAll(selector);
      for (var i = 0; i < found.length; i++) out.push(found[i]);
      var all = root.querySelectorAll("*");
      for (var j = 0; j < all.length; j++) {
        if (all[j].shadowRoot) walk(all[j].shadowRoot, selector, out);
      }
      return out;
    }

    function collect(win, selector) {
      var out = walk(win.document, selector, []);
      var roots = win.__driftClosedRoots || [];
      for (var i = 0; i < roots.length; i++) {
        var root = roots[i].deref ? roots[i].deref() : null;
        if (root && root.host && root.host.isConnected) walk(root, selector, out);
      }
      return out;
    }

    function bestVideo(win) {
      var videos = collect(win, "video");
      var best = null;
      var bestScore = -1;
      for (var i = 0; i < videos.length; i++) {
        var video = videos[i];
        var rect;
        try { rect = video.getBoundingClientRect(); } catch (e) { continue; }
        var area = Math.max(rect.width * rect.height, (video.videoWidth || 0) * (video.videoHeight || 0));
        // A playing video outranks any paused one whatever its size; among
        // equals, the larger picture wins.
        var score = area + (video.paused ? 0 : 1e9) + (video.readyState >= 2 ? 1e6 : 0);
        if (score > bestScore) {
          bestScore = score;
          best = video;
        }
      }
      return best;
    }

    // The last resort: a player that draws its picture on a `<canvas>`
    // (WebGL players, cloud-gaming and some streaming sites) has no video
    // element at all. Only something big enough to be the picture counts –
    // canvases are everywhere as charts, captchas and decorations.
    function bestCanvas(win) {
      var canvases = collect(win, "canvas");
      var best = null;
      var bestArea = 0;
      for (var i = 0; i < canvases.length; i++) {
        var rect;
        try { rect = canvases[i].getBoundingClientRect(); } catch (e) { continue; }
        if (rect.width < 240 || rect.height < 135) continue;
        var area = rect.width * rect.height;
        if (area > bestArea) {
          bestArea = area;
          best = canvases[i];
        }
      }
      return best;
    }

    // Document PiP exists only in a top-level document, so a frame builds no
    // window. What it does instead is answer for its own video – see
    // `installFrameAgent`.
    if (window.self !== window.top) {
      installFrameAgent();
      return;
    }
    // The engine offers Document Picture-in-Picture to secure pages only;
    // on a plain-http page it is missing, and Drift's window with it. A
    // window of the same kind is opened instead: an empty `about:blank`
    // popup belonging to this page, which the tab's new-window handler
    // turns into the very same frameless Drift window once `pip_opening`
    // has announced it – so http pages float videos exactly as https ones.
    if (!window.documentPictureInPicture && typeof window.open === "function") {
      try {
        Object.defineProperty(window, "documentPictureInPicture", {
          configurable: true,
          value: {
            window: null,
            requestWindow: function (options) {
              var width = Math.round((options && options.width) || 400);
              var height = Math.round((options && options.height) || 269);
              var win = window.open("about:blank", "_blank", "popup,width=" + width + ",height=" + height);
              if (!win) return Promise.reject(new Error("the window was refused"));
              return Promise.resolve(win);
            },
          },
        });
      } catch (e) {}
    }
    if (!window.documentPictureInPicture) {
      if (!window.__driftPip) window.__driftPip = { trigger: nativeTrigger };
      return;
    }
    if (window.__driftPip) return;

    function notifyLeft() {
      try {
        window.__TAURI__.core.invoke("plugin:page-bridge|pip_left");
      } catch (e) {}
    }

    // ---- controllers -------------------------------------------------
    //
    // The window is built once, against one of these. Both answer the same
    // questions and take the same commands; what differs is whether the
    // video is an element this document owns or a track arriving from a
    // frame it cannot touch.

    function pipEvent(target, type, pipWindow) {
      try {
        var event = new Event(type, { bubbles: true });
        if (pipWindow) event.pictureInPictureWindow = pipWindow;
        target.dispatchEvent(event);
      } catch (e) {}
    }

    // The video is right here: the element itself goes into the window, and
    // every control drives it directly.
    //
    // The page's inline style is left on the element: the window's own
    // stylesheet out-ranks it with `!important` (see `build`). Stripping it
    // on the way in and writing a copy back on the way out used to hand the
    // player a stale size – whatever it had set before the window opened,
    // over anything it set since.
    function localController(video) {
      var handlers = [];
      var placeholder = null;
      var home = null;
      var homeNext = null;
      var disposed = false;
      // Whether it was playing the last time the window was seen open – for
      // a window torn down without warning, by which point the engine may
      // already have paused the element on its way out.
      var lastPlaying = !video.paused;

      function emit() {
        for (var i = 0; i < handlers.length; i++) handlers[i]();
      }
      for (var i = 0; i < STATE_EVENTS.length; i++) {
        video.addEventListener(STATE_EVENTS[i], emit);
      }

      // Back where it came from, by the best route still standing: its own
      // placeholder, else the container it was taken out of. A player that
      // rebuilt its markup while the video was away (single-page sites do
      // on navigation) took the placeholder with it, and the video used to
      // stay behind in the closed window – gone from the page for good.
      function putBack() {
        if (placeholder && placeholder.isConnected && placeholder.parentNode) {
          placeholder.parentNode.insertBefore(video, placeholder);
        } else if (home && home.isConnected) {
          if (homeNext && homeNext.parentNode === home) home.insertBefore(video, homeNext);
          else home.appendChild(video);
        }
        if (placeholder && placeholder.parentNode) {
          placeholder.parentNode.removeChild(placeholder);
        }
      }

      return {
        video: video,
        ratio: video.videoWidth && video.videoHeight
          ? video.videoHeight / video.videoWidth
          : 9 / 16,
        attach: function () {
          // Keeps the page's layout intact while the element is elsewhere: a
          // video yanked out of a flow-sized container collapses everything
          // around it, and putting it back into the wrong place afterwards
          // is worse than the gap.
          var rect = video.getBoundingClientRect();
          home = video.parentNode;
          homeNext = video.nextSibling;
          placeholder = document.createElement("div");
          placeholder.style.width = rect.width + "px";
          placeholder.style.height = rect.height + "px";
          if (home) home.insertBefore(placeholder, video);
          return video;
        },
        isPaused: function () { return video.paused; },
        isMuted: function () { return video.muted; },
        time: function () { return video.currentTime; },
        duration: function () { return video.duration; },
        passive: function () { return false; },
        toggle: function () {
          if (video.paused) {
            var played = video.play();
            if (played && played.catch) played.catch(function () {});
          } else {
            video.pause();
          }
        },
        seek: function (seconds) { video.currentTime = seconds; },
        setMuted: function (muted) { video.muted = muted; },
        onChange: function (handler) { handlers.push(handler); },
        onFail: function () {},
        track: function () { lastPlaying = !video.paused; },
        dispose: function (tornDown) {
          if (disposed) return;
          disposed = true;
          var wasPlaying = !video.paused || (tornDown && lastPlaying);
          for (var i = 0; i < STATE_EVENTS.length; i++) {
            video.removeEventListener(STATE_EVENTS[i], emit);
          }
          putBack();
          if (!video.isConnected) return;
          if (wasPlaying && video.paused) {
            var played = video.play();
            if (played && played.catch) played.catch(function () {});
          } else if (video.paused && video.readyState >= 2 && isFinite(video.duration)) {
            // A paused element moved between documents comes back with an
            // empty picture until its next frame – on a paused video, never.
            // Seeking to where it already is repaints that frame.
            try { video.currentTime = video.currentTime; } catch (e) {}
          }
        },
      };
    }

    // A player drawn on a canvas. Its picture is captured as a stream; it
    // has no transport anybody outside the player can drive, so the
    // window's controls are hidden rather than shown doing nothing.
    function canvasController(canvas) {
      var stream = null;
      try { stream = canvas.captureStream(30); } catch (e) { return null; }
      if (!stream || !stream.getVideoTracks().length) return null;
      var rect = canvas.getBoundingClientRect();
      return {
        ratio: rect.width && rect.height ? rect.height / rect.width : 9 / 16,
        attach: function (doc) {
          var element = doc.createElement("video");
          element.muted = true;
          element.autoplay = true;
          element.setAttribute("playsinline", "");
          element.srcObject = stream;
          var played = element.play();
          if (played && played.catch) played.catch(function () {});
          return element;
        },
        isPaused: function () { return false; },
        isMuted: function () { return false; },
        time: function () { return 0; },
        duration: function () { return 0; },
        passive: function () { return true; },
        toggle: function () {},
        seek: function () {},
        setMuted: function () {},
        onChange: function () {},
        onFail: function () {},
        dispose: function () {
          stream.getTracks().forEach(function (track) { track.stop(); });
        },
      };
    }

    // The video is inside a cross-origin frame: nothing about it can be read
    // or moved from here, so the frame sends its picture up as a track and
    // its state as messages, and takes commands back the same way.
    function mirrorController(win, ratio) {
      var handlers = [];
      var failures = [];
      var state = { paused: false, muted: false, currentTime: 0, duration: 0, passive: false };
      var element = null;
      var pending = null;
      var pendingCopy = null;
      var copying = false;
      var pc = null;
      var live = true;
      var arrived = false;
      var failed = false;
      var renegotiated = false;
      var timer = null;
      var heard = false;

      function emit() {
        if (copying) followCopy();
        for (var i = 0; i < handlers.length; i++) handlers[i]();
      }

      function send(message) {
        try { win.postMessage(message, "*"); } catch (e) {}
      }

      // The fallback for a frame whose video cannot be captured at all: a
      // plain file served from another origin taints the element, and the
      // engine refuses `captureStream` on it outright. Such a file is just a
      // URL, so the window plays its own muted copy of it and keeps it in
      // step with the original from the frame's state reports. Streamed
      // players (MSE, `blob:` sources) are never this case – they capture.
      function useCopy(src, at) {
        arrived = true;
        if (!live) return;
        if (!element) {
          pendingCopy = { src: src, at: at };
          return;
        }
        copying = true;
        try {
          element.srcObject = null;
          element.src = src;
          element.addEventListener("loadedmetadata", function seekOnce() {
            element.removeEventListener("loadedmetadata", seekOnce);
            try { element.currentTime = state.currentTime || at || 0; } catch (e) {}
          });
          element.addEventListener("error", fail);
          start();
        } catch (e) {
          fail();
        }
      }

      function followCopy() {
        if (!element || element.readyState < 1) return;
        if (state.paused && !element.paused) element.pause();
        else if (!state.paused && element.paused) start();
        if (Math.abs(element.currentTime - state.currentTime) > 1.5) {
          try { element.currentTime = state.currentTime; } catch (e) {}
        }
      }

      function fail() {
        if (!live) return;
        live = false;
        failed = true;
        for (var i = 0; i < failures.length; i++) failures[i]();
      }

      function start() {
        if (!element) return;
        var played = element.play();
        if (played && played.catch) played.catch(function () {});
      }

      // The track can arrive before the window has been built, so it waits
      // in `pending` until there is an element to give it to.
      function useStream(stream) {
        arrived = true;
        if (!live) return;
        if (!element) {
          pending = stream;
          return;
        }
        try {
          element.srcObject = stream;
          // A stream attached before the element is ready leaves it sitting
          // on its first frame with a rejected `play()` nobody sees, which
          // looks exactly like a still image. Asking again at each point the
          // element becomes playable costs nothing and covers it.
          start();
          watch();
        } catch (e) {
          fail();
        }
      }

      // Frames actually moving is a separate question from a track having
      // arrived: a transferred track can land dead, and a connection can
      // negotiate and then carry nothing. `currentTime` on a stream-backed
      // element advances only as frames do, so it is the honest test.
      //
      // The first failure is not fatal – it re-asks the frame for the other
      // transport, which is the one this exists to fall back to. The second
      // closes the window rather than leaving a photograph in it.
      function watch() {
        if (timer) return;
        var last = -1;
        var strikes = 0;
        timer = window.setInterval(function () {
          if (!live || !element) return;
          if (state.paused) { strikes = 0; return; }
          var now = element.currentTime;
          if (now > last + 0.01) {
            last = now;
            strikes = 0;
            return;
          }
          start();
          if (++strikes < 4) return;
          strikes = 0;
          last = -1;
          if (renegotiated) {
            fail();
          } else {
            renegotiated = true;
            if (pc) {
              try { pc.close(); } catch (e) {}
              pc = null;
            }
            send({ __drift: "pip-mirror-start", transport: "connection" });
          }
        }, 500);
      }

      function accept(sdp) {
        try {
          // A second offer means the frame was asked to renegotiate; the
          // connection that carried nothing is of no further use.
          if (pc) {
            try { pc.close(); } catch (e) {}
          }
          pc = new RTCPeerConnection();
          if (exemptRtc) exemptRtc(pc);
          pc.onicecandidate = function (event) {
            if (event.candidate) {
              send({ __drift: "pip-ice", candidate: JSON.parse(JSON.stringify(event.candidate)) });
            }
          };
          pc.ontrack = function (event) {
            useStream(
              event.streams && event.streams[0] ? event.streams[0] : new MediaStream([event.track])
            );
          };
          pc.setRemoteDescription({ type: "offer", sdp: sdp })
            .then(function () { return pc.createAnswer(); })
            .then(function (answer) { return pc.setLocalDescription(answer); })
            .then(function () { send({ __drift: "pip-answer", sdp: pc.localDescription.sdp }); })
            .catch(fail);
        } catch (e) {
          fail();
        }
      }

      function onMessage(event) {
        if (!live || event.source !== win) return;
        var data = event.data;
        if (!data || typeof data !== "object") return;
        if (data.__drift === "pip-state") {
          heard = true;
          state.paused = !!data.paused;
          state.muted = !!data.muted;
          state.currentTime = data.currentTime || 0;
          state.duration = data.duration || 0;
          state.passive = !!data.passive;
          emit();
        } else if (
          data.__drift === "pip-source" &&
          typeof data.src === "string" &&
          /^https?:/i.test(data.src)
        ) {
          useCopy(data.src, data.currentTime || 0);
        } else if (data.__drift === "pip-track" && data.track) {
          try { useStream(new MediaStream([data.track])); } catch (e) { fail(); }
        } else if (data.__drift === "pip-offer") {
          accept(data.sdp);
        } else if (data.__drift === "pip-ice" && pc && data.candidate) {
          try { pc.addIceCandidate(data.candidate).catch(function () {}); } catch (e) {}
        } else if (data.__drift === "pip-mirror-failed") {
          fail();
        }
      }

      window.addEventListener("message", onMessage);
      send({ __drift: "pip-mirror-start" });
      // Silence from the frame means it has no capturable video – some
      // players run on a canvas, some on protected media – and the window
      // closes rather than sitting there black. A frame that *is* answering
      // with state while its picture is still being waited for gets longer:
      // a player on its poster has no track to give until it decodes one.
      window.setTimeout(function () {
        if (arrived) return;
        if (!heard) {
          fail();
          return;
        }
        window.setTimeout(function () { if (!arrived) fail(); }, 8000);
      }, 5000);

      return {
        ratio: ratio,
        attach: function (doc) {
          element = doc.createElement("video");
          element.autoplay = true;
          element.addEventListener("loadedmetadata", start);
          element.addEventListener("canplay", start);
          // The page's own element is still playing and still audible. This
          // one carries the picture only, which also keeps the two from
          // drifting apart in sound.
          element.muted = true;
          element.setAttribute("playsinline", "");
          if (pending) {
            var stream = pending;
            pending = null;
            useStream(stream);
          } else if (pendingCopy) {
            var copy = pendingCopy;
            pendingCopy = null;
            useCopy(copy.src, copy.at);
          }
          return element;
        },
        isPaused: function () { return state.paused; },
        isMuted: function () { return state.muted; },
        time: function () { return state.currentTime; },
        duration: function () { return state.duration; },
        passive: function () { return state.passive; },
        // Commands are answered by the frame's own `pip-state` message, but
        // the local copy is updated straight away so the button responds to
        // the click rather than to the round trip.
        toggle: function () {
          state.paused = !state.paused;
          send({ __drift: "pip-cmd", action: state.paused ? "pause" : "play" });
          emit();
        },
        seek: function (seconds) {
          state.currentTime = seconds;
          send({ __drift: "pip-cmd", action: "seek", value: seconds });
          emit();
        },
        setMuted: function (muted) {
          state.muted = muted;
          send({ __drift: "pip-cmd", action: "muted", value: muted });
          emit();
        },
        onChange: function (handler) { handlers.push(handler); },
        // Negotiation can lose before there is a window to close – the
        // handler is registered by `build`, which runs a round trip later –
        // so a failure that already happened is delivered on subscription.
        onFail: function (handler) {
          failures.push(handler);
          if (failed) handler();
        },
        dispose: function () {
          live = false;
          window.removeEventListener("message", onMessage);
          if (timer) {
            window.clearInterval(timer);
            timer = null;
          }
          send({ __drift: "pip-mirror-stop" });
          if (pc) {
            try { pc.close(); } catch (e) {}
            pc = null;
          }
          if (element && copying) {
            try {
              element.removeAttribute("src");
              element.load();
            } catch (e) {}
          }
        },
      };
    }

    // ---- opening -----------------------------------------------------

    // The window that is open right now, for the parts of the standard API
    // players ask about it through (see the overrides at the end).
    var active = null;

    function openWith(controller) {
      if (window.__driftPipOpen) {
        controller.dispose();
        return Promise.reject(new Error("busy"));
      }
      window.__driftPipOpen = true;

      // Controls float over the picture instead of sitting in bars beside
      // it, so the window is exactly the video's shape: no letterboxing, and
      // no chrome eating into a window this small.
      var width = 420;
      var height = Math.round(width * (controller.ratio || 9 / 16));

      // Rust has to know a window is about to be requested, or it routes it
      // into a tab like any other popup – see `BrowserState::pip_pending`.
      // Awaiting this keeps the user activation the request needs: that is
      // time-based, and this is one IPC round trip.
      var announced;
      try {
        announced = window.__TAURI__.core.invoke("plugin:page-bridge|pip_opening");
      } catch (e) {
        announced = Promise.resolve();
      }

      return announced
        .catch(function () {})
        .then(function () {
          return window.documentPictureInPicture.requestWindow({ width: width, height: height });
        })
        .then(function (pip) { return build(pip, controller); })
        .catch(function (err) {
          window.__driftPipOpen = false;
          controller.dispose();
          throw err;
        });
    }

    function open(video) {
      if (!video) return Promise.reject(new Error("no video"));
      // The player asking again for the video that is already floating –
      // a toggle button pressed twice – gets the window it already has.
      if (active && active.video === video) return Promise.resolve(active.handle);
      return openWith(localController(video));
    }

    function openCanvas(canvas) {
      var controller = canvas && canvasController(canvas);
      if (!controller) return Promise.reject(new Error("canvas cannot be captured"));
      return openWith(controller);
    }

    // Asks every frame whether it has something to float. Frames are asked
    // rather than inspected because a cross-origin document cannot be
    // inspected at all. A video settles it at once; a canvas only counts if
    // no frame turns up a video in the time allowed. Resolves with the
    // answer, or `null` for silence.
    function askFrames() {
      return new Promise(function (resolve) {
        var settled = false;
        var canvasAnswer = null;

        function answer(event) {
          return {
            source: event.source,
            kind: event.data.kind === "canvas" ? "canvas" : "video",
            ratio: event.data.width && event.data.height
              ? event.data.height / event.data.width
              : frameRatio(event.source),
          };
        }

        function onAnswer(event) {
          if (settled || !event.data || event.data.__drift !== "pip-frame-video") return;
          var found = answer(event);
          if (found.kind === "canvas") {
            if (!canvasAnswer) canvasAnswer = found;
            return;
          }
          settled = true;
          window.removeEventListener("message", onAnswer);
          resolve(found);
        }

        window.addEventListener("message", onAnswer);
        probe(window, 0);

        // Long enough for a message round trip through a few frames, short
        // enough to stay inside the user activation the window request
        // needs.
        window.setTimeout(function () {
          if (settled) return;
          settled = true;
          window.removeEventListener("message", onAnswer);
          resolve(canvasAnswer);
        }, 250);
      });
    }

    function openFromFrames() {
      return askFrames().then(function (found) {
        if (!found) throw new Error("no video in any frame");
        return openWith(mirrorController(found.source, found.ratio));
      });
    }

    // Same-origin frames are searched as well as the page itself: their
    // elements can be moved into the window like any other, so an embedded
    // player on the site's own domain is floated directly rather than
    // mirrored.
    function pickDeep(win, depth) {
      try {
        var found = bestVideo(win);
        if (found) return found;
      } catch (e) {
        return null; // cross-origin – mirrored instead
      }
      if (depth > 3) return null;
      for (var i = 0; i < win.frames.length; i++) {
        var inner = pickDeep(win.frames[i], depth + 1);
        if (inner) return inner;
      }
      return null;
    }

    // The toolbar button. In order of preference: a video this document can
    // move; a video in a frame, mirrored; a canvas player here; a canvas
    // player in a frame.
    function trigger() {
      if (active) {
        try { active.win.focus(); } catch (e) {}
        return Promise.resolve(active.handle);
      }
      var video = pickDeep(window, 0);
      if (video) return open(video);
      return askFrames().then(function (found) {
        if (found && found.kind === "video") {
          return openWith(mirrorController(found.source, found.ratio));
        }
        var canvas = bestCanvas(window);
        var drawn = canvas && canvasController(canvas);
        if (drawn) return openWith(drawn);
        if (found) return openWith(mirrorController(found.source, found.ratio));
        throw new Error("nothing to float");
      });
    }

    function probe(win, depth) {
      for (var i = 0; i < win.frames.length; i++) {
        try { win.frames[i].postMessage({ __drift: "pip-probe" }, "*"); } catch (e) {}
        if (depth < 3) probe(win.frames[i], depth + 1);
      }
    }

    // Shape of the frame that answered, for the window's starting size, in
    // case the frame reported no intrinsic size for its video. A player
    // nested deeper than one frame answers from a window that is not a
    // direct child, so the chain is walked up first – `parent` is readable
    // across origins, unlike anything inside.
    function frameRatio(source) {
      try {
        var win = source;
        for (var step = 0; step < 6 && win && win.parent !== window; step++) {
          if (win.parent === win) return 9 / 16;
          win = win.parent;
        }
        var frames = document.querySelectorAll("iframe");
        for (var i = 0; i < frames.length; i++) {
          if (frames[i].contentWindow === win) {
            var rect = frames[i].getBoundingClientRect();
            if (rect.width && rect.height) return rect.height / rect.width;
          }
        }
      } catch (e) {}
      return 9 / 16;
    }

    // A player's own PiP button, pressed inside a frame. It arrives having
    // been passed up the frame chain; which frame it came from is worked out
    // by asking all of them, exactly as the toolbar button does.
    window.addEventListener("message", function (event) {
      if (!event.data || event.data.__drift !== "pip-frame-request") return;
      openFromFrames().catch(function () {});
    });

    // ---- the window --------------------------------------------------

    function build(pip, controller) {
      var doc = pip.document;
      var SVG = "http://www.w3.org/2000/svg";

      // Lucide, 24x24, the same icons and stroke weight the toolbar uses so
      // this window reads as part of the browser rather than a web page.
      var ICONS = {
        play: ["M6 3l14 9-14 9z"],
        pause: ["M6 4h4v16H6z", "M14 4h4v16h-4z"],
        back10: ["M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8", "M3 3v5h5"],
        forward10: ["M21 12a9 9 0 1 1-9-9 9.75 9.75 0 0 1 6.74 2.74L21 8", "M21 3v5h-5"],
        volume: ["M11 5 6 9H2v6h4l5 4z", "M16 9a5 5 0 0 1 0 6", "M19.4 5.6a9 9 0 0 1 0 12.8"],
        muted: ["M11 5 6 9H2v6h4l5 4z", "M22 9l-6 6", "M16 9l6 6"],
        back: ["M15 3h6v6", "M10 14 21 3", "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"],
        close: ["M18 6 6 18", "M6 6l12 12"],
      };

      function icon(name) {
        var svg = doc.createElementNS(SVG, "svg");
        svg.setAttribute("viewBox", "0 0 24 24");
        svg.setAttribute("width", "16");
        svg.setAttribute("height", "16");
        svg.setAttribute("stroke", "currentColor");
        svg.setAttribute("stroke-width", "2.25");
        svg.setAttribute("stroke-linecap", "round");
        svg.setAttribute("stroke-linejoin", "round");
        // Play/pause read as solid shapes; the rest are line icons.
        svg.setAttribute("fill", name === "play" || name === "pause" ? "currentColor" : "none");
        ICONS[name].forEach(function (d) {
          var path = doc.createElementNS(SVG, "path");
          path.setAttribute("d", d);
          svg.appendChild(path);
        });
        return svg;
      }

      var style = doc.createElement("style");
      style.textContent = [
        "*{box-sizing:border-box}",
        "html,body{height:100%;margin:0;overflow:hidden;background:#0e0e10;color:#ececf1;",
        "font-family:-apple-system,'Segoe UI',system-ui,sans-serif}",
        "#stage{position:relative;height:100%;background:#000}",
        // Every one of these is `!important`, and that is the whole point.
        //
        // On the moved-element path the `<video>` in this window is still the
        // page's element, still driven by the page's player script. `attach`
        // strips the inline sizing it arrived with – but the player writes it
        // again the moment anything changes, and the loudest such moment is
        // the next video starting: YouTube sets `width: 1707px; height: 960px`
        // straight onto the element for whatever size its own page-sized
        // player wants. An inline declaration beats an ordinary rule from a
        // stylesheet, so the second video played at the *page's* dimensions
        // inside a 420-pixel window – which looks exactly like a small corner
        // of the picture, because that is what it was.
        //
        // The page's stylesheets do not follow the element into this document,
        // so inline is the only thing to out-rank, and `!important` does it
        // without fighting the player: its inline values stay where they are,
        // are handed back untouched when the window closes, and simply do not
        // decide anything while the element is up here.
        "#stage>video{width:100%!important;height:100%!important;",
        "min-width:0!important;min-height:0!important;",
        "max-width:none!important;max-height:none!important;",
        // Geometry a player can set inline alongside the size, and which would
        // otherwise shift the picture out of the window it is meant to fill.
        "position:static!important;left:auto!important;top:auto!important;",
        "margin:0!important;transform:none!important;",
        "object-fit:contain!important;background:#000}",
        // Both overlays fade together, and only while the window is being
        // used – a floating player is mostly watched, not operated.
        ".overlay{position:absolute;left:0;right:0;display:flex;align-items:center;gap:2px;",
        "padding:8px 10px;opacity:0;transition:opacity 140ms ease;pointer-events:none}",
        "body[data-active] .overlay{opacity:1;pointer-events:auto}",
        "#top{top:0;padding-top:22px;background:linear-gradient(to bottom,rgba(0,0,0,.72),transparent)}",
        // Always present and always draggable, unlike the overlays: a
        // floating window with nothing to grab most of the time is the thing
        // this replaces. Faint until pointed at so it doesn't sit on the
        // picture as a permanent bar.
        "#drag{position:absolute;top:0;left:0;right:0;height:22px;z-index:2;cursor:grab;",
        "display:flex;align-items:center;justify-content:center;",
        "background:linear-gradient(to bottom,rgba(0,0,0,.45),transparent);opacity:.35;",
        "transition:opacity 140ms ease}",
        "#drag:hover,body[data-active] #drag{opacity:1}",
        "#drag:active{cursor:grabbing}",
        "#drag span{width:34px;height:4px;border-radius:99px;background:rgba(255,255,255,.55)}",
        "#bottom{bottom:0;flex-direction:column;align-items:stretch;gap:6px;",
        "background:linear-gradient(to top,rgba(0,0,0,.78),transparent)}",
        "#title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;",
        "font-size:12px;color:#d6d6dd;cursor:grab}",
        "#row{display:flex;align-items:center;gap:2px}",
        "button{display:flex;align-items:center;justify-content:center;gap:6px;flex-shrink:0;",
        "height:30px;min-width:30px;padding:0 7px;border:none;border-radius:8px;",
        "background:transparent;color:#ececf1;font:inherit;font-size:12px;cursor:pointer;",
        "transition:background 120ms ease}",
        "button:hover{background:rgba(255,255,255,.14)}",
        "button:focus-visible{outline:2px solid #6b7cff;outline-offset:-2px}",
        "#time{margin-left:auto;padding-right:4px;font-size:11.5px;color:#b9b9c4;",
        "font-variant-numeric:tabular-nums}",
        // The default range control looks like a form field, which is wrong
        // on top of a video.
        // The part already played is filled in, as in every player: `--p` is
        // the position, set by `paint` below.
        "#seek{-webkit-appearance:none;appearance:none;width:100%;height:4px;border-radius:99px;",
        "background:linear-gradient(to right,var(--accent,#6b7cff) 0,var(--accent,#6b7cff) var(--p,0%),rgba(255,255,255,.28) var(--p,0%));",
        "cursor:pointer;transition:height .12s}",
        "#seek:hover{height:6px}",
        "#seek::-webkit-slider-thumb{-webkit-appearance:none;width:12px;height:12px;",
        "border-radius:50%;background:var(--accent,#6b7cff);border:none}",
      ].join("");
      doc.head.appendChild(style);

      // The browser's current accent, so the progress bar follows the theme
      // like the rest of Drift. The window is built before the answer lands,
      // so it opens in the default and is recoloured a moment later.
      try {
        window.__TAURI__.core.invoke("plugin:page-bridge|pip_accent").then(function (accent) {
          if (accent) doc.documentElement.style.setProperty("--accent", accent);
        }).catch(function () {});
      } catch (err) {}

      var media = controller.attach(doc);

      var stage = doc.createElement("div");
      stage.id = "stage";
      stage.appendChild(media);
      doc.body.appendChild(stage);

      var drag = doc.createElement("div");
      drag.id = "drag";
      drag.title = "Drag to move";
      drag.appendChild(doc.createElement("span"));
      stage.appendChild(drag);

      // `-webkit-app-region: drag` needs a runtime feature that isn't
      // enabled here, so the move is handed to the window manager through
      // Rust instead – see `commands::media::pip_start_drag`. This handler
      // runs in the *page's* context (it was registered from the page's
      // script), which is what gives it access to the bridge at all.
      function startDrag(e) {
        if (e.button !== 0) return;
        e.preventDefault();
        try {
          window.__TAURI__.core.invoke("plugin:page-bridge|pip_start_drag").catch(function () {});
        } catch (err) {}
      }
      drag.addEventListener("pointerdown", startDrag);

      var top = doc.createElement("div");
      top.className = "overlay";
      top.id = "top";
      stage.appendChild(top);

      var title = doc.createElement("div");
      title.id = "title";
      title.textContent = document.title || "Picture in picture";
      title.addEventListener("pointerdown", startDrag);
      top.appendChild(title);

      var bottom = doc.createElement("div");
      bottom.className = "overlay";
      bottom.id = "bottom";
      stage.appendChild(bottom);

      var seek = doc.createElement("input");
      seek.type = "range";
      seek.id = "seek";
      seek.min = "0";
      seek.max = "1000";
      seek.value = "0";
      seek.setAttribute("aria-label", "Seek");
      bottom.appendChild(seek);

      var row = doc.createElement("div");
      row.id = "row";
      bottom.appendChild(row);

      function button(parent, iconName, label, onClick, text) {
        var b = doc.createElement("button");
        b.title = label;
        b.setAttribute("aria-label", label);
        b.appendChild(icon(iconName));
        if (text) {
          var span = doc.createElement("span");
          span.textContent = text;
          b.appendChild(span);
        }
        b.addEventListener("click", onClick);
        parent.appendChild(b);
        return b;
      }

      function swapIcon(button, name) {
        var old = button.querySelector("svg");
        if (old) button.replaceChild(icon(name), old);
      }

      // Closing the window is what puts the video back and re-focuses the
      // tab it came from (see the `pagehide` handler below), so both of
      // these are the same action wearing different labels: one says where
      // you end up, the other just dismisses the window.
      button(top, "back", "Return the video to its tab", function () { pip.close(); }, "Back to tab");
      button(top, "close", "Close", function () { pip.close(); });

      function toggle() { controller.toggle(); }
      var playPause = button(row, controller.isPaused() ? "play" : "pause", "Play/pause", toggle);

      function skip(seconds) {
        var duration = controller.duration();
        var target = controller.time() + seconds;
        if (target < 0) target = 0;
        if (duration && isFinite(duration) && target > duration) target = duration;
        controller.seek(target);
      }
      button(row, "back10", "Back 10 seconds", function () { skip(-10); });
      button(row, "forward10", "Forward 10 seconds", function () { skip(10); });

      var mute = button(row, controller.isMuted() ? "muted" : "volume", "Mute", function () {
        controller.setMuted(!controller.isMuted());
      });

      var time = doc.createElement("div");
      time.id = "time";
      row.appendChild(time);

      // `input` seeks while dragging; `sync` skips the track mid-drag so the
      // thumb doesn't fight the pointer.
      var seeking = false;
      seek.addEventListener("pointerdown", function () { seeking = true; });
      seek.addEventListener("pointerup", function () { seeking = false; });
      function paint() {
        seek.style.setProperty("--p", Number(seek.value) / 10 + "%");
      }
      seek.addEventListener("input", function () {
        paint();
        var duration = controller.duration();
        if (!duration || !isFinite(duration)) return;
        controller.seek((Number(seek.value) / 1000) * duration);
      });

      function clock(seconds) {
        if (!isFinite(seconds)) return "0:00";
        var m = Math.floor(seconds / 60);
        var s = Math.floor(seconds % 60);
        return m + ":" + (s < 10 ? "0" : "") + s;
      }

      function sync() {
        var paused = controller.isPaused();
        swapIcon(playPause, paused ? "play" : "pause");
        playPause.title = paused ? "Play" : "Pause";

        var muted = controller.isMuted();
        swapIcon(mute, muted ? "muted" : "volume");
        mute.title = muted ? "Unmute" : "Mute";

        var duration = controller.duration();
        var current = controller.time();
        if (!seeking && duration && isFinite(duration)) {
          seek.value = String(Math.round((current / duration) * 1000));
          paint();
        }
        time.textContent = clock(current) + " / " + clock(duration);

        // A canvas player has no transport to drive, and a live stream has
        // no length to seek along: controls that would only sit there doing
        // nothing are hidden instead.
        bottom.style.display = controller.passive() ? "none" : "";
        var seekable = duration && isFinite(duration);
        seek.style.visibility = seekable ? "" : "hidden";
        time.style.display = seekable ? "" : "none";
      }
      sync();
      controller.onChange(sync);

      // A mirror that never arrives, or one whose frame goes away, leaves a
      // window with nothing in it – better closed than black.
      controller.onFail(function () {
        try { pip.close(); } catch (e) {}
      });

      // Controls appear on movement and go away again shortly after it
      // stops: in a window this small, permanently visible chrome covers a
      // real share of the picture.
      var idleTimer = null;
      function wake() {
        doc.body.setAttribute("data-active", "");
        if (idleTimer) pip.clearTimeout(idleTimer);
        idleTimer = pip.setTimeout(function () {
          doc.body.removeAttribute("data-active");
        }, 2200);
      }
      wake();
      doc.addEventListener("pointermove", wake);
      doc.addEventListener("pointerdown", wake);
      doc.addEventListener("keydown", wake);
      doc.addEventListener("pointerleave", function () {
        doc.body.removeAttribute("data-active");
      });

      doc.addEventListener("keydown", function (e) {
        if (e.key === " " || e.key === "k") {
          e.preventDefault();
          toggle();
        } else if (e.key === "ArrowLeft") {
          skip(-5);
        } else if (e.key === "ArrowRight") {
          skip(5);
        } else if (e.key === "m") {
          controller.setMuted(!controller.isMuted());
        } else if (e.key === "Escape") {
          pip.close();
        }
      });

      // Double-click the picture to play/pause, the way every player works.
      stage.addEventListener("dblclick", function (e) {
        if (e.target === media) toggle();
      });

      // What a player's `requestPictureInPicture()` resolves with: the
      // standard API hands back a window object players read the size of
      // and listen on for resizes.
      var handle = {
        get width() { return pip.innerWidth; },
        get height() { return pip.innerHeight; },
        onresize: null,
        addEventListener: function (type, listener) { pip.addEventListener(type, listener); },
        removeEventListener: function (type, listener) { pip.removeEventListener(type, listener); },
      };
      pip.addEventListener("resize", function (e) {
        if (typeof handle.onresize === "function") handle.onresize(e);
      });

      active = { win: pip, controller: controller, video: controller.video || null, handle: handle };
      // Players keep their own PiP button in step by these events; without
      // them a site's button stayed in its "enter" state with the video
      // already floating, and pressing it again did nothing.
      if (controller.video) pipEvent(controller.video, "enterpictureinpicture", handle);

      // The one path that must never be missed: whether the window was
      // closed from its own button, ours, or by the tab navigating away, the
      // controller has to be told – for a moved element that is what puts it
      // back in the page, and for a mirror it is what stops the capture.
      //
      // `pagehide` is the ordinary signal, but a window destroyed from
      // outside (the system closing it, the webview hosting it torn down)
      // can go without one – and a moved video then went down with it. The
      // watchdog notices the window is gone either way.
      var finished = false;
      var watchdog = null;
      function finish(tornDown) {
        if (finished) return;
        finished = true;
        if (watchdog) window.clearInterval(watchdog);
        window.__driftPipOpen = false;
        active = null;
        controller.dispose(tornDown);
        if (controller.video) pipEvent(controller.video, "leavepictureinpicture", handle);
        notifyLeft();
      }
      pip.addEventListener("pagehide", function () { finish(false); });
      watchdog = window.setInterval(function () {
        if (!pip.closed) {
          if (controller.track) controller.track();
          return;
        }
        finish(true);
      }, 250);

      return handle;
    }

    window.__driftPip = { open: open, openFromFrames: openFromFrames, trigger: trigger };

    // The rest of the standard API, answered for Drift's window. Players
    // decide whether to enter or leave by `document.pictureInPictureElement`
    // and leave through `document.exitPictureInPicture()`; the engine's own
    // versions know nothing of this window, so a site's PiP toggle could
    // open it but never close it again.
    try {
      Object.defineProperty(Document.prototype, "pictureInPictureElement", {
        configurable: true,
        get: function () { return this === document && active ? active.video : null; },
      });
      Object.defineProperty(Document.prototype, "pictureInPictureEnabled", {
        configurable: true,
        get: function () { return true; },
      });
      Document.prototype.exitPictureInPicture = function () {
        if (!active) {
          return Promise.reject(new DOMException("No Picture-in-Picture window", "InvalidStateError"));
        }
        try { active.win.close(); } catch (e) {}
        return Promise.resolve();
      };
    } catch (e) {}

    // A player in a frame leaving through its own button: passed up the
    // chain the same way its request to enter was.
    window.addEventListener("message", function (event) {
      if (!event.data || event.data.__drift !== "pip-frame-exit" || !active) return;
      try { active.win.close(); } catch (e) {}
    });

    // The page's own Picture-in-Picture button ends up here too, so every
    // route into PiP produces the same window. A failure stays a failure:
    // handing it to the engine is what put a second, foreign player in the
    // app in the first place.
    if (window.HTMLVideoElement) {
      HTMLVideoElement.prototype.requestPictureInPicture = function () {
        var video = this;
        try {
          return open(video);
        } catch (e) {
          return Promise.reject(e);
        }
      };
    }

    // ---- inside a frame ----------------------------------------------

    // Everything the top document cannot do for itself across an origin
    // boundary: find the video, describe it, capture it, and drive it.
    // Nothing here opens a window – the one window is always the top
    // document's.
    // Where Drift's own window cannot be built (a plain-http page, where the
    // engine offers no Document Picture-in-Picture), the engine's window is
    // the only Picture-in-Picture there is: better than none. The same video
    // is chosen as for Drift's window; one inside a frame from another site
    // is asked to float itself.
    function nativeFloat(video) {
      try { video.removeAttribute("disablepictureinpicture"); } catch (e) {}
      if (typeof video.requestPictureInPicture !== "function") {
        return Promise.reject(new Error("this engine has no Picture-in-Picture"));
      }
      return video.requestPictureInPicture();
    }

    function nativeTrigger() {
      try {
        if (document.pictureInPictureElement && document.exitPictureInPicture) {
          return document.exitPictureInPicture();
        }
      } catch (e) {}
      var video = null;
      try { video = pickDeep(window, 0); } catch (e) {}
      if (video) return nativeFloat(video);
      var asked = 0;
      (function ask(win, depth) {
        for (var i = 0; i < win.frames.length; i++) {
          try { win.frames[i].postMessage({ __drift: "pip-native" }, "*"); asked++; } catch (e) {}
          if (depth < 3) ask(win.frames[i], depth + 1);
        }
      })(window, 0);
      if (asked) return Promise.resolve();
      return Promise.reject(new Error("no video on this plain-http page"));
    }

    function installFrameAgent() {
      if (window.__driftPipAgent) return;
      window.__driftPipAgent = true;

      var session = null;
      // A request from this frame's own player button, waiting to hear
      // whether the top document took it up.
      var request = null;

      // A video if there is one; otherwise a canvas big enough to be a
      // player's picture.
      function pickSource() {
        var video = bestVideo(window);
        if (video) return { el: video, kind: "video" };
        var canvas = bestCanvas(window);
        if (canvas) return { el: canvas, kind: "canvas" };
        return null;
      }

      function post(target, message, transfer) {
        try {
          if (transfer) target.postMessage(message, "*", transfer);
          else target.postMessage(message, "*");
          return true;
        } catch (e) {
          return false;
        }
      }

      function pushState(target, source) {
        if (source.kind === "canvas") {
          post(target, { __drift: "pip-state", paused: false, muted: false, currentTime: 0, duration: 0, passive: true });
          return;
        }
        var video = source.el;
        post(target, {
          __drift: "pip-state",
          paused: video.paused,
          muted: video.muted,
          currentTime: video.currentTime,
          duration: isFinite(video.duration) ? video.duration : 0,
        });
      }

      // Same handle shape the top document gives its own players.
      function frameHandle(source) {
        return {
          width: source.el.clientWidth || 0,
          height: source.el.clientHeight || 0,
          onresize: null,
          addEventListener: function () {},
          removeEventListener: function () {},
        };
      }

      function stop() {
        if (!session) return;
        var ended = session;
        session = null;
        if (ended.kind === "video") {
          for (var i = 0; i < STATE_EVENTS.length; i++) {
            ended.el.removeEventListener(STATE_EVENTS[i], ended.push);
          }
          pipEvent(ended.el, "leavepictureinpicture", ended.handle);
        }
        if (ended.pc) {
          try { ended.pc.close(); } catch (e) {}
        }
      }

      function start(target, transport) {
        stop();
        var source = pickSource();
        var capture = source && (source.el.captureStream || source.el.mozCaptureStream);
        if (!capture) {
          post(target, { __drift: "pip-mirror-failed" });
          return;
        }

        // State first, picture second. A player sitting on its poster has
        // decoded nothing yet, so it has no track to give – but it does have
        // a duration and a paused flag, and the window's controls are built
        // from those. Reporting straight away means the window opens with a
        // working transport bar while the capture is still being waited for.
        var push = function () { pushState(target, source); };
        if (source.kind === "video") {
          for (var i = 0; i < STATE_EVENTS.length; i++) {
            source.el.addEventListener(STATE_EVENTS[i], push);
          }
        }
        session = {
          el: source.el,
          kind: source.kind,
          target: target,
          push: push,
          pc: null,
          handle: frameHandle(source),
        };
        push();
        if (source.kind === "video") {
          pipEvent(source.el, "enterpictureinpicture", session.handle);
          if (request && request.video === source.el) request.resolve(session.handle);
        }
        if (request) {
          window.clearTimeout(request.timer);
          request = null;
        }
        acquire(source, capture, target, transport, 0);
      }

      // `captureStream` on a video that has not produced a frame yet returns
      // a stream with no video track at all. That is not a refusal, it is a
      // "not yet" – a paused JW Player showing its poster is the ordinary
      // case – so it is asked again a few times before giving up. The budget
      // stays under the top document's own patience for a mirror that never
      // arrives.
      //
      // A *refusal* is different: a plain file from another origin taints
      // the element and the engine will not capture it at all. That file is
      // only a URL, so the top document is handed the URL instead and plays
      // its own muted copy in step with this one.
      function acquire(source, capture, target, transport, attempt) {
        if (!session || session.el !== source.el) return;

        var stream = null;
        var track = null;
        var refused = false;
        try {
          stream = source.kind === "canvas" ? capture.call(source.el, 30) : capture.call(source.el);
          track = stream.getVideoTracks()[0];
        } catch (e) {
          refused = true;
        }

        if (!track) {
          var src = source.kind === "video" ? source.el.currentSrc || "" : "";
          if (refused && /^https?:/i.test(src)) {
            post(target, { __drift: "pip-source", src: src, currentTime: source.el.currentTime || 0 });
            return;
          }
          if (attempt >= 15) {
            post(target, { __drift: "pip-mirror-failed" });
            return;
          }
          window.setTimeout(function () {
            acquire(source, capture, target, transport, attempt + 1);
          }, 200);
          return;
        }

        // Cheapest route first: the track handed over as it is, with no
        // encoder in the middle. Only some engine versions allow that across
        // an origin boundary, and on some it is allowed but arrives carrying
        // nothing – which the top document notices and answers by asking for
        // this same capture over a connection instead.
        if (transport !== "connection" && post(target, { __drift: "pip-track", track: track }, [track])) {
          return;
        }

        try {
          var pc = new RTCPeerConnection();
          if (exemptRtc) exemptRtc(pc);
          session.pc = pc;
          pc.onicecandidate = function (event) {
            if (event.candidate) {
              post(target, {
                __drift: "pip-ice",
                candidate: JSON.parse(JSON.stringify(event.candidate)),
              });
            }
          };
          pc.addTrack(track, stream);
          pc.createOffer()
            .then(function (offer) { return pc.setLocalDescription(offer); })
            .then(function () { post(target, { __drift: "pip-offer", sdp: pc.localDescription.sdp }); })
            .catch(function () { post(target, { __drift: "pip-mirror-failed" }); });
        } catch (e) {
          post(target, { __drift: "pip-mirror-failed" });
        }
      }

      function command(data) {
        // Only the session a permitted request started (see `mayShare`): a
        // page above must not be able to drive a frame's player on its own.
        if (!session || session.kind !== "video") return;
        var video = session.el;
        if (!video) return;
        if (data.action === "play") {
          var played = video.play();
          if (played && played.catch) played.catch(function () {});
        } else if (data.action === "pause") {
          video.pause();
        } else if (data.action === "seek") {
          video.currentTime = data.value;
        } else if (data.action === "muted") {
          video.muted = !!data.value;
        }
      }

      // Whether this frame may hand its picture to the page above it.
      //
      // This frame cannot tell the browser's script in the page above from
      // that page's own: both are just scripts up there. So the page's say-so
      // is worth nothing, and a site could embed a frame of another site the
      // visitor is signed in to and ask it for its video or canvas. Two things
      // are not the page's to claim: this frame's own player button having
      // asked (`request`, set below by this frame itself), and the browser
      // saying the person pressed the toolbar's Picture-in-Picture button on
      // this tab.
      function mayShare() {
        if (request) return Promise.resolve(true);
        try {
          return window.__TAURI__.core
            .invoke("plugin:page-bridge|pip_frame_allowed")
            .then(function (ok) { return ok === true; }, function () { return false; });
        } catch (e) {
          return Promise.resolve(false);
        }
      }

      window.addEventListener("message", function (event) {
        var data = event.data;
        if (!data || typeof data !== "object") return;
        var from = event.source;
        try {
          if (data.__drift === "pip-native") {
            mayShare().then(function (ok) {
              if (!ok) return;
              var own = bestVideo(window);
              if (own) nativeFloat(own).catch(function () {});
            });
          } else if (data.__drift === "pip-probe") {
            mayShare().then(function (ok) {
              if (!ok) return;
              var source = pickSource();
              if (!source) return;
              var el = source.el;
              post(from, {
                __drift: "pip-frame-video",
                kind: source.kind,
                width: source.kind === "video" ? el.videoWidth || 0 : el.clientWidth || 0,
                height: source.kind === "video" ? el.videoHeight || 0 : el.clientHeight || 0,
              });
            });
          } else if (data.__drift === "pip-mirror-start") {
            var transport = data.transport;
            mayShare().then(function (ok) {
              if (ok) start(from, transport);
            });
          } else if (data.__drift === "pip-answer") {
            if (session && session.pc) {
              session.pc
                .setRemoteDescription({ type: "answer", sdp: data.sdp })
                .catch(function () {});
            }
          } else if (data.__drift === "pip-ice") {
            if (session && session.pc && data.candidate) {
              session.pc.addIceCandidate(data.candidate).catch(function () {});
            }
          } else if (data.__drift === "pip-cmd") {
            command(data);
          } else if (data.__drift === "pip-mirror-stop") {
            stop();
          } else if (data.__drift === "pip-frame-request" || data.__drift === "pip-frame-exit") {
            // From a frame below this one: pass it along. Only the top
            // document has the window.
            window.parent.postMessage(data, "*");
          }
        } catch (e) {}
      });

      // The player's own Picture-in-Picture button.
      if (window.HTMLVideoElement) {
        HTMLVideoElement.prototype.requestPictureInPicture = function () {
          var video = this;
          // A frame on the page's own origin can hand its element straight
          // to the top document, which moves it into the window – no
          // capture, so nothing that could refuse to be captured.
          try {
            if (window.top.__driftPip) return window.top.__driftPip.open(video);
          } catch (e) {}

          // Otherwise it asks upwards and the top document mirrors this
          // frame – the same window the toolbar button gives. The promise
          // settles when the mirror actually starts, which is what a player
          // waits on before switching its button over.
          if (session && session.el === video) return Promise.resolve(session.handle);
          if (request) {
            window.clearTimeout(request.timer);
            request.reject(new DOMException("Superseded", "AbortError"));
          }
          return new Promise(function (resolve, reject) {
            request = {
              video: video,
              resolve: resolve,
              reject: reject,
              timer: window.setTimeout(function () {
                request = null;
                reject(new DOMException("Picture-in-Picture did not open", "NotAllowedError"));
              }, 3000),
            };
            try {
              window.parent.postMessage({ __drift: "pip-frame-request" }, "*");
            } catch (e) {}
          });
        };
      }

      // The rest of the standard API, answered for the mirror this frame is
      // feeding – see the same overrides in the top document.
      try {
        Object.defineProperty(Document.prototype, "pictureInPictureElement", {
          configurable: true,
          get: function () {
            return this === document && session && session.kind === "video" ? session.el : null;
          },
        });
        Object.defineProperty(Document.prototype, "pictureInPictureEnabled", {
          configurable: true,
          get: function () { return true; },
        });
        Document.prototype.exitPictureInPicture = function () {
          try {
            if (window.top.__driftPip) return window.top.document.exitPictureInPicture();
          } catch (e) {}
          if (!session) {
            return Promise.reject(new DOMException("No Picture-in-Picture window", "InvalidStateError"));
          }
          window.parent.postMessage({ __drift: "pip-frame-exit" }, "*");
          return Promise.resolve();
        };
      } catch (e) {}
    }
  } catch (e) {}
})();"##;

/// Installed at document creation ahead of [`INSTALL_SCRIPT`], in every frame.
///
/// The engine reaches native Picture-in-Picture by two routes no script sits
/// on: the item in its own video context menu, and Auto Picture-in-Picture.
/// Both respect `disablepictureinpicture` on the element, so this sets that
/// attribute on every video that appears — including ones added later, which
/// is what the observer is for.
///
/// Setting it plainly would also take away the site's own button: players
/// read the IDL property and hide their control when it is true. So the
/// property is redefined to report `false` and swallow writes, leaving page
/// script with the view it had while the engine sees the attribute. That
/// button then goes through the `requestPictureInPicture` override in
/// [`INSTALL_SCRIPT`] and opens Drift's window.
pub const SUPPRESS_SCRIPT: &str = r##"(function () {
  try {
    if (window.__driftPipSuppress) return;
    if (!window.HTMLVideoElement) return;

    var proto = HTMLVideoElement.prototype;
    var descriptor = Object.getOwnPropertyDescriptor(proto, "disablePictureInPicture");
    if (descriptor && descriptor.configurable) {
      Object.defineProperty(proto, "disablePictureInPicture", {
        configurable: true,
        enumerable: descriptor.enumerable,
        get: function () { return false; },
        set: function () {},
      });
    }

    // `setAttribute` rather than the property: the property is the one just
    // masked, and it is the attribute the engine reads.
    function mark(node) {
      try {
        if (node && node.tagName === "VIDEO") node.setAttribute("disablepictureinpicture", "");
      } catch (e) {}
    }

    function markAll(root) {
      try {
        mark(root);
        if (root && root.querySelectorAll) {
          Array.prototype.forEach.call(root.querySelectorAll("video"), mark);
        }
      } catch (e) {}
    }

    function suppress() {
      markAll(document);
      if (!window.MutationObserver) return;
      // Re-attached on every call rather than only created once: at document
      // creation there may be no `documentElement` to watch yet, and the one
      // that exists then can still be replaced by the real parse.
      if (window.__driftPipObserver) window.__driftPipObserver.disconnect();
      if (!document.documentElement && !document.body) return;
      // A site's player is usually built after this script runs, and some
      // (YouTube among them) re-create the element on every navigation
      // within the page – so a one-off sweep is not enough. Attribute
      // changes are watched too: writing the property is neutered above,
      // but a player that sets the attribute directly could still clear it.
      window.__driftPipObserver = new MutationObserver(function (records) {
        for (var i = 0; i < records.length; i++) {
          var record = records[i];
          if (record.type === "attributes") {
            if (!record.target.hasAttribute("disablepictureinpicture")) mark(record.target);
            continue;
          }
          Array.prototype.forEach.call(record.addedNodes, markAll);
        }
      });
      window.__driftPipObserver.observe(document.documentElement || document, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["disablepictureinpicture"],
      });
    }

    window.__driftPipSuppress = suppress;
    suppress();
    document.addEventListener("DOMContentLoaded", suppress);
  } catch (e) {}
})();"##;

/// Evaluated by the toolbar button. The choice of what to float lives in
/// [`INSTALL_SCRIPT`] (`trigger`): the same search the page's own button and
/// the frame agents use, so the toolbar and a site's player can never pick
/// differently. If the opener isn't there — an older runtime without
/// Document PiP — the button does nothing, which is the point: the engine's
/// own window is not an acceptable substitute.
pub const TRIGGER_SCRIPT: &str = r##"(function () {
  // A failure is reported for the log (`pip_failed`): nothing on screen
  // says why a video did not float, and the reason is what fixing it needs.
  function report(e) {
    try {
      var reason = (e && (e.name ? e.name + ": " : "") + (e.message || e)) || "unknown";
      window.__TAURI__.core.invoke("plugin:page-bridge|pip_failed", { reason: String(reason) }).catch(function () {});
    } catch (x) {}
  }
  try {
    if (window.__driftPip && window.__driftPip.trigger) {
      window.__driftPip.trigger().catch(report);
    } else {
      report("the page has no Picture-in-Picture support loaded");
    }
  } catch (e) {
    report(e);
  }
})();"##;

#[cfg(test)]
mod tests {
    use super::INSTALL_SCRIPT;

    /// The frame agent streams its video or canvas to whoever messages it, so
    /// every message that makes it do so must wait for `mayShare`. The page
    /// above a frame can send any message at all.
    #[test]
    fn a_frame_hands_its_picture_up_only_after_being_allowed() {
        assert!(INSTALL_SCRIPT.contains("plugin:page-bridge|pip_frame_allowed"));
        for message in ["pip-native", "pip-probe", "pip-mirror-start"] {
            let at = INSTALL_SCRIPT
                .find(&format!("data.__drift === \"{message}\""))
                .unwrap_or_else(|| panic!("no handler for {message}"));
            let handler = &INSTALL_SCRIPT[at..at + 160];
            assert!(handler.contains("mayShare()"), "{message} is answered without asking");
        }
        // Driving a frame's player needs a session a permitted request began.
        assert!(INSTALL_SCRIPT.contains("if (!session || session.kind !== \"video\") return;"));
    }
}
