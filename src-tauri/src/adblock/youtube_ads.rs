/// YouTube's in-stream video ads are served from the same CDN endpoints as
/// regular video content, so they can't be blocked at the network level
/// without also breaking real playback. Real ad blockers (uBlock Origin
/// included) instead strip the ad markers out of YouTube's own player
/// response data before the player ever sees them, so no ad is scheduled in
/// the first place.
///
/// This is registered as a Tauri `initialization_script`, which WebView2
/// runs on every document creation *before* the page's own scripts (via
/// `AddScriptToExecuteOnDocumentCreated`) — required so our `fetch`/XHR
/// patches and the `ytInitialPlayerResponse` property interceptor are in
/// place before YouTube's code runs. It's a no-op on non-YouTube pages.
pub const BLOCK_SCRIPT: &str = r#"
(function () {
  if (window.__adblockYtInstalled) return;
  window.__adblockYtInstalled = true;

  // Everything below only matters on YouTube itself. This used to run
  // unconditionally on every site (initialization_script has no per-domain
  // scoping of its own), and the DOM-polling fallback further down searched
  // *any* page for buttons whose text loosely matched "skip" in a dozen
  // languages, then clicked whatever else happened to be layered on top of
  // it if it looked occluded – which reliably misfired on ordinary video
  // players and search inputs on completely unrelated sites (random
  // play/pause toggling, stolen input focus). Bail out immediately
  // everywhere else.
  var host = window.location.hostname;
  if (host !== 'www.youtube.com' && host !== 'youtube.com' && host !== 'm.youtube.com' &&
      host !== 'www.youtube-nocookie.com' && host !== 'youtube-nocookie.com') {
    return;
  }

  // --- Self-check --------------------------------------------------------
  //
  // When an ad or the block gets through anyway, this says what the page
  // looked like at the time -- which fields the player response carried,
  // which of them this script knew to remove, how the block was recognised --
  // so the fix is one rule aimed at what changed rather than a guess from a
  // screenshot. Drained by the Rust side on the round trip it already makes
  // for the skip button (adblock::webview_filter), into its own journal: no
  // page-bridge call, so nothing a strict CSP would report naming us.
  // Once per kind per video, and a few dozen per page at most.
  var diagQueue = [];
  var diagSeen = {};
  var diagLeft = 30;
  // Video id -> what its last player response looked like.
  var responses = {};
  function report(kind, details) {
    var id = watchedVideoId() || '';
    var key = kind + ':' + id;
    if (diagSeen[key] || diagLeft <= 0) return;
    diagSeen[key] = true;
    diagLeft--;
    var entry = { kind: kind, at: new Date().toLocaleString('sv'), video: id };
    for (var k in details) entry[k] = details[k];
    entry.response = responses[id] || null;
    if (diagQueue.length < 20) diagQueue.push(entry);
  }
  window.__driftYtDrain = function () {
    if (!diagQueue.length) return null;
    var out = diagQueue;
    diagQueue = [];
    return out;
  };

  // The fields stripAds removes. Anything else ad-shaped in a response is
  // what to look at first when an ad gets through.
  var KNOWN_AD_KEYS = ['adPlacements', 'adSlots', 'playerAds', 'adBreakHeartbeatParams'];
  var AD_SHAPED_KEY = /^ad[A-Z_]|Ads?$|Ads?[A-Z]|[sS]ponsor|[pP]romo|[eE]nforce|[sS]sai|[sS]titch/;
  function summarize(data, via) {
    var summary = {
      via: via || 'unknown',
      status: (data.playabilityStatus && data.playabilityStatus.status) || null,
      removed: KNOWN_AD_KEYS.filter(function (k) { return k in data; }),
      unknownAdKeys: Object.keys(data).filter(function (k) {
        return KNOWN_AD_KEYS.indexOf(k) === -1 && AD_SHAPED_KEY.test(k);
      }).slice(0, 12),
      enforcementMessage: false,
      adRanges: 0,
      stitched: false,
    };
    try {
      var renderers = data.auxiliaryUi && data.auxiliaryUi.messageRenderers;
      summary.enforcementMessage = !!(renderers && renderers.enforcementMessageViewModel);
    } catch (e) {}
    return summary;
  }

  // --- Ads stitched into the video itself ------------------------------
  //
  // More and more, the ad is not a separate clip the player switches to but
  // seconds of the same stream. Nothing can be cut out of the data then;
  // what can be done is to know where those seconds are and jump past them.
  // The player response says where (each placement's time offsets), before
  // stripAds deletes it.
  //
  // A client-side ad's placement marks where it would *interrupt* the
  // video, not seconds of it, so a range is only jumped when the player
  // itself shows an ad is on (its ad-showing class) or the placement says
  // it is stitched in.
  var adRanges = {};
  function recordAdRanges(data, id, summary) {
    var placements = data.adPlacements;
    if (!id || !placements || !placements.length) return;
    var ranges = [];
    placements.forEach(function (placement) {
      try {
        var stitched = /ssai|stitch/i.test(JSON.stringify(placement));
        if (stitched) summary.stitched = true;
        var offset = placement.adPlacementRenderer.config.adPlacementConfig.adTimeOffset;
        var start = Number(offset.offsetStartMilliseconds);
        var end = Number(offset.offsetEndMilliseconds);
        // An ad is seconds to a few minutes long; anything else is not a
        // range of ad to jump.
        if (isFinite(start) && isFinite(end) && start >= 0 && end - start >= 1000 && end - start <= 180000) {
          ranges.push({ start: start / 1000, end: end / 1000, stitched: stitched });
        }
      } catch (e) {}
    });
    adRanges[id] = ranges;
    summary.adRanges = ranges.length;
  }
  function skipStitchedAd(video, adShowing) {
    var id = watchedVideoId();
    var ranges = id && adRanges[id];
    if (!ranges || !ranges.length || !isFinite(video.duration)) return false;
    var t = video.currentTime;
    for (var i = 0; i < ranges.length; i++) {
      var range = ranges[i];
      if (!adShowing && !range.stitched) continue;
      // A range past the end of what is playing belongs to some other
      // timeline -- a separate ad clip's, say.
      if (range.end > video.duration + 1) continue;
      if (t >= range.start - 0.25 && t < range.end - 0.5) {
        video.currentTime = range.end;
        report('stitched-ad-skipped', {
          from: Math.round(t),
          to: Math.round(range.end),
          markedByPlayer: adShowing,
        });
        return true;
      }
    }
    return false;
  }

  // Videos whose player response came back blocked for ad blocking (see
  // coverBlockedPlayer), by id, with what the response said.
  var blockedVideos = {};
  function noteBlocked(data) {
    try {
      var status = data.playabilityStatus;
      if (!status || status.status === 'OK') return;
      var screen = JSON.stringify(status.errorScreen || {}) + ' ' + JSON.stringify(status.reason || '');
      // The block offers YouTube Premium and is built from an
      // "enforcement" message; no other playback error does either.
      if (!/nforcement|premium/i.test(screen)) return;
      var id = (data.videoDetails && data.videoDetails.videoId) || watchedVideoId();
      if (id) {
        blockedVideos[id] = {
          status: status.status,
          reason: JSON.stringify(status.reason || '').slice(0, 160),
          errorScreen: Object.keys(status.errorScreen || {}),
        };
      }
    } catch (e) {}
  }

  function stripAds(data, via) {
    if (!data || typeof data !== 'object') return data;
    noteBlocked(data);
    try {
      var id = (data.videoDetails && data.videoDetails.videoId) || null;
      var summary = summarize(data, via);
      recordAdRanges(data, id, summary);
      if (id) responses[id] = summary;
    } catch (e) {}
    // Only real ad data is removed. YouTube also sends tiny decoy responses
    // whose ad fields are bare `true` -- `{"adPlacements":true,...}` --
    // which carry no ad at all; the only thing deleting those can do is tell
    // a check that something deleted them.
    KNOWN_AD_KEYS.forEach(function (key) {
      if (key in data && typeof data[key] !== 'boolean') delete data[key];
    });
    // YouTube's anti-adblock notice ("the player will be blocked after
    // 3 videos") arrives in the same response, as a message to show.
    try {
      var renderers = data.auxiliaryUi && data.auxiliaryUi.messageRenderers;
      if (renderers) delete renderers.enforcementMessageViewModel;
    } catch (e) {}
    return data;
  }

  // The endpoints whose responses carry a player response. `/player` is the
  // one this started with; moving between videos inside the site now goes
  // through `/get_watch` instead, which answers with
  // `[{playerResponse: ...}, {watchNextResponse: ...}]` -- unwatched, every
  // video after the first one opened played its ads (the self-check journal
  // showed exactly that: ads only on videos reached in-site, with no player
  // response ever seen for them). Shorts use `/reel/`.
  function carriesPlayerData(url) {
    return typeof url === 'string' &&
      /\/youtubei\/v1\/(?:player|get_watch|reel\/)/.test(url);
  }

  // A player response wherever it sits in one of those payloads: the
  // response itself, a `playerResponse` field of it, or either inside an
  // array of them -- two levels is as deep as YouTube nests it.
  function stripPlayerData(data, via, depth) {
    if (!data || typeof data !== 'object') return;
    if (depth === undefined) depth = 2;
    if (Array.isArray(data)) {
      if (depth > 0) data.forEach(function (item) { stripPlayerData(item, via, depth - 1); });
      return;
    }
    if (data.playerResponse && typeof data.playerResponse === 'object') {
      stripAds(data.playerResponse, via);
    }
    if (data.videoDetails || data.playabilityStatus ||
        KNOWN_AD_KEYS.some(function (k) { return k in data; })) {
      stripAds(data, via);
    }
  }

  // The notice is also switched on by a flag in the page's own config, which
  // turns up after this script runs and is rewritten on navigation – kept
  // off as long as the page is open.
  // Whether the flag was ever found switched on -- for the self-check: a
  // notice showing with this still false means YouTube moved the switch.
  var enforcementFlagSeen = false;
  function quietEnforcement() {
    [window.yt && window.yt.config_, window.ytcfg && window.ytcfg.data_].forEach(function (config) {
      try {
        var popups = config && config.openPopupConfig && config.openPopupConfig.supportedPopups;
        if (popups && popups.adBlockMessageViewModel !== false) {
          enforcementFlagSeen = true;
          popups.adBlockMessageViewModel = false;
        }
      } catch (e) {}
    });
  }
  quietEnforcement();
  setInterval(quietEnforcement, 500);

  // And if it shows anyway: the dialog and its dimmed backdrop go, and the
  // video it paused carries on.
  function removeEnforcement() {
    var notice = document.querySelector('ytd-enforcement-message-view-model');
    if (!notice) return;
    report('enforcement-notice', {
      configFlagSeen: enforcementFlagSeen,
      inDialog: !!notice.closest('tp-yt-paper-dialog'),
    });
    var dialog = notice.closest('tp-yt-paper-dialog') || notice;
    dialog.remove();
    document.querySelectorAll('tp-yt-iron-overlay-backdrop').forEach(function (backdrop) {
      backdrop.remove();
    });
    try { document.body.style.removeProperty('overflow'); } catch (e) {}
    resumeVideo();
    // The notice pauses the player itself (its own `pauseVideo()`, traced),
    // and not always before this has removed it -- when the notice goes
    // first, the pause lands on a video nothing is left to restart, which is
    // what "the video does not start, it sits paused" was. So the player is
    // watched for a while after: a pause in that window that the person did
    // not ask for is undone.
    enforcementGuardUntil = Date.now() + ENFORCEMENT_GUARD_MS;
    enforcementSeenAt = Date.now();
  }
  function resumeVideo() {
    var video = document.querySelector('#movie_player video, video.html5-main-video');
    if (video && video.paused && !video.ended) {
      var played = video.play();
      if (played && played.catch) played.catch(function () {});
    }
  }
  var ENFORCEMENT_GUARD_MS = 5000;
  var enforcementGuardUntil = 0;
  // When the notice was last seen on this page. A pause can come well after
  // it -- on a slow connection the player is still buffering when the
  // window above has run out -- so once the notice has shown, a pause
  // nobody asked for in a video's first seconds is undone too.
  var enforcementSeenAt = 0;
  var GUARDED_OPENING_SECONDS = 10;
  // A pause within this long of a click or key press is the person's own.
  var lastUserInput = 0;
  ['pointerdown', 'keydown'].forEach(function (type) {
    document.addEventListener(type, function () { lastUserInput = Date.now(); }, true);
  });
  document.addEventListener('pause', function (event) {
    var video = event.target;
    if (!video || video.tagName !== 'VIDEO' || !video.closest || !video.closest('#movie_player')) return;
    var now = Date.now();
    // The person's own pause: a click or key on the page, or this browser's
    // media panel and media keys, which mark what they pause.
    if (now - lastUserInput < 1000 || video.dataset.driftPaused === '1' || video.ended) return;
    // An ad's own clip ending pauses too; that belongs to the ad handling.
    if (getAdState().isAdShowing) return;
    var guarded = now < enforcementGuardUntil ||
      (enforcementSeenAt > 0 && video.currentTime < GUARDED_OPENING_SECONDS);
    // Into the self-check journal either way, so a pause that still gets
    // through says when it came and why it was let stand.
    report('unrequested-pause', {
      videoSecond: Math.round(video.currentTime * 10) / 10,
      secondsSinceNotice: enforcementSeenAt ? Math.round((now - enforcementSeenAt) / 100) / 10 : null,
      resumed: guarded,
    });
    if (guarded) setTimeout(resumeVideo, 0);
  }, true);
  // This script runs before the page has even an <html> element, so
  // nothing here may wait for one: a <style> appended to "the head or the
  // root" was appended to neither, and the observer below watched nothing
  // -- the notice showed as if none of this existed. A constructed sheet
  // needs no element (and no CSP allowance), and `document` itself can be
  // observed from the start.
  function addSheet(css) {
    try {
      var sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      document.adoptedStyleSheets = document.adoptedStyleSheets.concat([sheet]);
    } catch (e) {}
  }
  addSheet(
    'ytd-enforcement-message-view-model, tp-yt-paper-dialog:has(ytd-enforcement-message-view-model) { display: none !important; }' +
    'tp-yt-iron-overlay-backdrop:has(~ tp-yt-paper-dialog ytd-enforcement-message-view-model) { display: none !important; }'
  );
  // YouTube rewrites its page constantly; one look per frame is plenty.
  var enforcementQueued = false;
  function queueEnforcementCheck() {
    if (enforcementQueued) return;
    enforcementQueued = true;
    requestAnimationFrame(function () {
      enforcementQueued = false;
      removeEnforcement();
    });
  }
  new MutationObserver(queueEnforcementCheck).observe(document, { childList: true, subtree: true });

  // The next step, after the notice: the player itself refuses ("to resume
  // playback, turn off your ad blocker") -- the server sends an error screen
  // in place of the video's streams, so there is nothing left in this page
  // to play. YouTube's embedded player (youtube-nocookie.com/embed) carries
  // no such check, so the blocked player is covered with that one, playing
  // the same video from the same second. Ads in it are stripped by this
  // same script, which runs in that frame too.
  function watchedVideoId() {
    try {
      var url = new URL(location.href);
      if (url.pathname === '/watch') return url.searchParams.get('v');
      var shorts = url.pathname.match(/^\/(?:shorts|live)\/([\w-]{6,})/);
      return shorts ? shorts[1] : null;
    } catch (e) {
      return null;
    }
  }
  function startSecond() {
    try {
      var t = new URL(location.href).searchParams.get('t') || '';
      var parts = t.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
      if (!parts) return 0;
      return (+(parts[1] || 0)) * 3600 + (+(parts[2] || 0)) * 60 + (+(parts[3] || 0));
    } catch (e) {
      return 0;
    }
  }
  function visible(el) {
    return !!el && el.getClientRects().length > 0 && !el.hidden;
  }
  // The error screen when it is the ad-blocking one, else null.
  function blockScreen() {
    var screens = document.querySelectorAll('#error-screen, yt-playability-error-supported-renderers, .ytp-error');
    for (var i = 0; i < screens.length; i++) {
      var screen = screens[i];
      if (!visible(screen)) continue;
      if (screen.querySelector('ytd-enforcement-message-view-model, [class*="enforcement"], a[href*="premium"]')) return screen;
    }
    return null;
  }
  var embed = null;
  function dropEmbed() {
    if (!embed) return;
    embed.remove();
    embed = null;
    document.documentElement.classList.remove('drift-yt-unblocked');
  }
  function coverBlockedPlayer() {
    var id = watchedVideoId();
    if (embed && (!id || embed.getAttribute('data-video') !== id || !embed.isConnected)) dropEmbed();
    if (!id || embed || window.__driftAdblockOff) return;
    var screen = blockScreen();
    if (!blockedVideos[id] && !screen) return;
    // Which of the two signs gave the block away matters: the screen alone
    // means the response's wording changed and noteBlocked no longer
    // recognises it.
    report('playback-blocked', {
      fromResponse: blockedVideos[id] || null,
      fromScreen: !!screen,
    });
    // The largest box among where the player and the error screen sit:
    // which one is shown differs between the default, theatre and
    // fullscreen layouts.
    var player = document.querySelector('#movie_player');
    var hosts = [screen && screen.parentElement, player, player && player.parentElement];
    var host = null;
    var area = 0;
    hosts.forEach(function (candidate) {
      if (!candidate) return;
      var box = candidate.getBoundingClientRect();
      if (box.width * box.height > area) {
        area = box.width * box.height;
        host = candidate;
      }
    });
    if (!host) return;
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    var start = startSecond();
    embed = document.createElement('iframe');
    embed.setAttribute('data-video', id);
    embed.src = 'https://www.youtube-nocookie.com/embed/' + encodeURIComponent(id) +
      '?autoplay=1&rel=0&playsinline=1' + (start ? '&start=' + start : '');
    embed.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen; clipboard-write';
    embed.allowFullscreen = true;
    embed.style.cssText =
      'position:absolute;inset:0;width:100%;height:100%;border:0;z-index:2147483647;background:#000;';
    host.appendChild(embed);
    document.documentElement.classList.add('drift-yt-unblocked');
    // Whatever the blocked player still holds stays silent underneath.
    document.querySelectorAll('#movie_player video').forEach(function (video) {
      try {
        video.muted = true;
        video.pause();
      } catch (e) {}
    });
  }
  addSheet(
    'html.drift-yt-unblocked #error-screen, html.drift-yt-unblocked yt-playability-error-supported-renderers,' +
    'html.drift-yt-unblocked .ytp-error { visibility: hidden !important; }'
  );
  var coverQueued = false;
  function queueCover() {
    if (coverQueued) return;
    coverQueued = true;
    requestAnimationFrame(function () {
      coverQueued = false;
      coverBlockedPlayer();
    });
  }
  if (window.top === window) {
    new MutationObserver(queueCover).observe(document, { childList: true, subtree: true });
    window.addEventListener('yt-navigate-finish', queueCover);
  }

  // Intercept fetch() calls to YouTube's player data endpoint.
  var originalFetch = window.fetch;
  if (originalFetch) {
    window.fetch = function () {
      var input = arguments[0];
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      var isPlayerRequest = carriesPlayerData(url);
      var promise = originalFetch.apply(this, arguments);
      if (!isPlayerRequest) return promise;
      return promise.then(function (response) {
        return response
          .clone()
          .json()
          .then(function (data) {
            stripPlayerData(data, url.indexOf('get_watch') !== -1 ? 'get_watch' : 'fetch');
            return new Response(JSON.stringify(data), {
              status: response.status,
              statusText: response.statusText,
              headers: response.headers,
            });
          })
          .catch(function () {
            return response;
          });
      });
    };
  }

  // Intercept XMLHttpRequest calls to the same endpoint (older player paths).
  var originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__isPlayerRequest = carriesPlayerData(typeof url === 'string' ? url : String(url));
    return originalOpen.apply(this, arguments);
  };
  var originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function () {
    if (this.__isPlayerRequest) {
      this.addEventListener('readystatechange', function () {
        if (this.readyState === 4 && this.responseText) {
          try {
            var data = JSON.parse(this.responseText);
            stripPlayerData(data, 'xhr');
            var stripped = JSON.stringify(data);
            Object.defineProperty(this, 'responseText', { value: stripped });
            Object.defineProperty(this, 'response', { value: stripped });
          } catch (e) {
            /* not JSON, or already consumed – leave as-is */
          }
        }
      });
    }
    return originalSend.apply(this, arguments);
  };

  // Intercept the inline `var ytInitialPlayerResponse = {...}` the initial
  // page HTML sets before any of the above requests happen.
  var initialValue;
  Object.defineProperty(window, 'ytInitialPlayerResponse', {
    configurable: true,
    get: function () {
      return initialValue;
    },
    set: function (value) {
      initialValue = stripAds(value, 'initial');
    },
  });

  // Fallback safety net: if an ad still starts playing (e.g. an ad type we
  // didn't strip, or YouTube renamed its player-response fields again), find
  // and click the skip button – but only inside the player element itself,
  // by class name, and only once we've already confirmed (via the player's
  // own ad-state classes, see isAdShowing below) that an ad is actually
  // showing. This used to also scan the *whole document* for any button
  // whose text loosely matched "skip" in a dozen languages, which was the
  // actual cause of stray clicks landing on unrelated site chrome – dropped
  // entirely rather than narrowed, since the class-based match already
  // covers YouTube's real skip button and doesn't need a text-based backup.
  function findSkipButton(player) {
    return player.querySelector(
      '.ytp-ad-skip-button, .ytp-skip-ad-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button-container button, [class*="skip-button"], [class*="ytp-ad-skip"]'
    );
  }

  function getAdState() {
    // Scoped to the actual player element's own ad-state classes, not a
    // document-wide substring match – a broad match kept "detecting" an ad
    // for a moment after it actually ended, which left the forced 16x
    // playback rate applied to the *real* video. That made the real video
    // blitz through in seconds and auto-advance to the next one (which
    // then showed its own ad, repeating the cycle).
    var player = document.querySelector('.html5-video-player');
    var isAdShowing =
      !!player && (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting'));
    return { player: player, isAdShowing: isAdShowing };
  }

  // Polled from Rust (window.chrome.webview.postMessage did not reliably
  // reach the native WebMessageReceived handler in this embedding, so the
  // Rust side asks for coordinates via eval_with_callback instead, which is
  // confirmed to round-trip reliably). Only ever returns coordinates while
  // the player itself confirms an ad is showing – this used to run the
  // button search unconditionally, so a false-positive match anywhere on the
  // page (the search box's own submit button, a "skip intro" chapter marker,
  // etc.) would make the Rust side fire a real trusted click there, which is
  // exactly what could steal focus out of an input the user was typing into.
  window.__adblockGetSkipCoords = function () {
    var state = getAdState();
    if (!state.isAdShowing || !state.player) return null;
    var el = findSkipButton(state.player);
    if (!el) return null;
    var rect = el.getBoundingClientRect();
    // Whatever point this returns gets a real, trusted click. Before its
    // countdown ends the button is in the DOM with no box (or hidden), and
    // its "centre" is then a point on the video – a trusted click there
    // toggles play/pause, which is what "the ad blocker keeps pausing the
    // video" was. So: a real box, and the button (or something inside it)
    // actually being what sits at that point.
    if (rect.width < 4 || rect.height < 4) return null;
    var x = rect.left + rect.width / 2;
    var y = rect.top + rect.height / 2;
    var hit = document.elementFromPoint(x, y);
    if (!hit || !(hit === el || el.contains(hit))) return null;
    return { x: x, y: y };
  };

  function simulateClick(el) {
    var rect = el.getBoundingClientRect();
    var x = rect.left + rect.width / 2;
    var y = rect.top + rect.height / 2;
    var opts = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: x,
      clientY: y,
      screenX: x,
      screenY: y,
      button: 0,
      buttons: 1,
    };

    // YouTube's skip button is a Polymer/Lit component that tracks its own
    // pointer gesture (position + timing) rather than just listening for a
    // bare 'click' bubble, so a real coordinate-bearing event sequence is
    // needed for it to register the tap at all.
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(function (type) {
      try {
        var EventCtor = type.indexOf('pointer') === 0 ? PointerEvent : MouseEvent;
        el.dispatchEvent(new EventCtor(type, opts));
      } catch (e) {
        /* ignore */
      }
    });

    // Native click() as a second attempt, in case the element itself (not a
    // descendant) is what actually owns the listener.
    try {
      el.click();
    } catch (e) {
      /* ignore */
    }
    // Deliberately no "click whatever's really on top" fallback here anymore
    // – guessing at an occluding element and clicking it unconditionally is
    // exactly what used to land real clicks on the video surface itself
    // (toggling play/pause) or on nearby chrome, instead of just no-op'ing
    // when the skip button turns out not to be interactable yet.
  }

  // Set once the safety cap above gives up on an ad that never ended, until
  // the player finally clears its ad class.
  var stuckAdFlag = false;

  function tick() {
    var state = getAdState();
    // The player's own video: the first one in the document is often a
    // hover preview on the home page or in the sidebar.
    var video = state.player ? state.player.querySelector('video') : null;

    // Ad seconds stitched into the video itself are jumped before anything
    // below treats them as a separate clip.
    if (video) {
      try {
        skipStitchedAd(video, state.isAdShowing);
      } catch (e) {
        /* ignore */
      }
    }

    if (state.isAdShowing && state.player) {
      var skipButton = findSkipButton(state.player);
      if (skipButton) {
        simulateClick(skipButton);
      }
    }

    // Upper bound on how long the forced mute/16x-rate can stay applied
    // before this safety net un-forces it on its own, regardless of what
    // the player's own ad-state classes say. `isAdShowing` comes entirely
    // from YouTube's own `ad-showing`/`ad-interrupting` classes – if the
    // player ever fails to clear them (seen in the wild after an ad
    // errors out instead of ending normally, or a UI refresh that changes
    // the class names again), the `else if` restore path below never runs
    // and the *real* video was left permanently muted at 16x speed with no
    // way back short of reloading the page. No real ad runs anywhere near
    // this long, so hitting it always means detection got stuck, never a
    // still-genuinely-playing ad.
    var MAX_FORCED_MS = 90000;
    // How long the same media has to stay flagged as an ad before it is
    // fast-forwarded. The player swaps the ad's media for the real video a
    // beat before it takes its `ad-showing` class off; a tick landing in that
    // gap saw "ad showing" over the *real* video and, for anything under two
    // minutes, seeked it straight to its end -- the video "skipping itself".
    // Muted right away; sped up and seeked only once it has held this long.
    var SETTLE_MS = 300;
    var now = Date.now();

    if (state.isAdShowing && video) {
      if (!video.__adblockForced) {
        // An ad got as far as playing: everything above it failed. What the
        // player looks like now says which way.
        report('ad-shown', {
          adDuration: isFinite(video.duration) ? Math.round(video.duration) : null,
          // A "clip" as long as a video is the video: the ad is in its stream.
          stitchedStream: isFinite(video.duration) && video.duration >= 121,
          skipButton: !!findSkipButton(state.player),
          playerClasses: String(state.player.className)
            .split(/\s+/)
            .filter(function (c) { return /ad/.test(c); })
            .slice(0, 8),
        });
        video.__adblockForced = true;
        video.__adblockForcedAt = now;
        video.__adblockPrevMuted = video.muted;
        video.__adblockPrevRate = video.playbackRate;
        video.__adblockSrc = video.currentSrc;
        video.__adblockSrcAt = now;
      } else if (video.currentSrc !== video.__adblockSrc) {
        // Other media under the same flag: the next ad, or the real video
        // with the flag not yet cleared. Back to normal speed until it has
        // shown which.
        video.__adblockSrc = video.currentSrc;
        video.__adblockSrcAt = now;
        try {
          video.playbackRate = video.__adblockPrevRate || 1;
        } catch (e) {
          /* ignore */
        }
      }
      if (now - video.__adblockForcedAt > MAX_FORCED_MS) {
        video.__adblockForced = false;
        video.muted = video.__adblockPrevMuted;
        try {
          video.playbackRate = video.__adblockPrevRate || 1;
        } catch (e) {
          /* ignore */
        }
        // The stylesheet below keys on the same stuck class, so it would go
        // on hiding the real picture after the speed and sound came back.
        stuckAdFlag = true;
        report('ad-stuck', {
          seconds: Math.round((now - video.__adblockForcedAt) / 1000),
          playerClasses: String(state.player.className)
            .split(/\s+/)
            .filter(function (c) { return /ad/.test(c); })
            .slice(0, 8),
        });
      } else if (!stuckAdFlag) {
        video.muted = true;
        if (now - video.__adblockSrcAt >= SETTLE_MS) {
          try {
            video.playbackRate = 16;
          } catch (e) {
            /* ignore */
          }
          // Ad durations are always short; this guard makes sure we can never
          // mistakenly fast-forward a real (much longer) video to its end.
          //
          // To just short of the end, and once: seeking to exactly `duration`
          // lands where a streamed ad has no data, and the player waited there
          // for good -- "0:15 / 0:15" on a black screen. The last fraction of
          // a second then plays out at 16x and the ad ends the way YouTube
          // expects an ad to end.
          if (video.duration && isFinite(video.duration) && video.duration < 121 &&
              video.currentTime < video.duration - 0.3) {
            video.currentTime = Math.max(0, video.duration - 0.15);
          }
        }
      }
    } else {
      stuckAdFlag = false;
      if (video && video.__adblockForced) {
        // Ad's gone – restore whatever playback state the real video should
        // actually have instead of leaving it muted/sped up.
        video.__adblockForced = false;
        video.muted = video.__adblockPrevMuted;
        try {
          video.playbackRate = video.__adblockPrevRate || 1;
        } catch (e) {
          /* ignore */
        }
      }
    }
    if (adSheet) adSheet.disabled = !!window.__driftAdblockOff || stuckAdFlag;
  }

  // Self-rescheduling rather than a fixed setInterval, so the cadence can
  // depend on document.hidden at the time each tick is scheduled: this is
  // just the fallback safety net (the fetch/XHR interception above already
  // stops most ads before they're ever scheduled), so a backgrounded
  // YouTube tab doesn't need it firing 6-7 times a second forever – that
  // was real, continuous CPU cost paid by every open YouTube tab whether or
  // not anyone was looking at it, the same class of always-on-tab-count
  // cost `suspension.rs`'s audio-check batching fixed for mutation storms.
  // Kept running rather than fully paused while hidden (just much slower)
  // since a background tab can still be playing audio the user is
  // listening to, and an ad slipping through should still get muted and
  // skipped, just with more latency than a foreground tab.
  var POLL_ACTIVE_MS = 150;
  var POLL_BACKGROUND_MS = 1000;

  // An ad that slips through is never seen. The skip above takes a moment
  // -- the next poll, then the seek -- and for that moment the ad played:
  // a flash of it on every skipped ad. YouTube marks its player
  // `ad-showing`/`ad-interrupting` as the ad starts, so a stylesheet keyed
  // on those classes hides the picture and the ad's own overlay in the very
  // frame the ad begins; what shows instead is the player's black. Opacity,
  // not display: the skip button stays where it is and can still be
  // pressed. A constructed sheet, which a page's CSP does not govern.
  var adSheet = null;
  try {
    adSheet = new CSSStyleSheet();
    adSheet.replaceSync(
      '.html5-video-player.ad-showing video, .html5-video-player.ad-interrupting video,' +
        '.html5-video-player.ad-showing .ytp-ad-player-overlay, .html5-video-player.ad-showing .ytp-ad-player-overlay-layout,' +
        '.html5-video-player.ad-showing .ytp-ad-module, .html5-video-player.ad-showing .video-ads,' +
        '.html5-video-player.ad-interrupting .ytp-ad-player-overlay-layout, .html5-video-player.ad-interrupting .video-ads' +
        '{ opacity: 0 !important; }'
    );
    document.adoptedStyleSheets = document.adoptedStyleSheets.concat([adSheet]);
  } catch (e) {
    adSheet = null;
  }

  // And the skip itself starts the moment the player says an ad began,
  // not at the next poll: muted before a sound of it is heard.
  //
  // Only on that change -- ad starting -- not on every class the player
  // flips: a seek itself flips several, and answering each with another
  // seek kept the ad from ever reaching its end.
  var observedPlayer = null;
  var sawAd = false;
  var classObserver = window.MutationObserver
    ? new MutationObserver(function () {
        if (window.__driftAdblockOff) return;
        var adNow = getAdState().isAdShowing;
        var started = adNow && !sawAd;
        sawAd = adNow;
        if (started) tick();
      })
    : null;
  function watchPlayer() {
    if (!classObserver) return;
    var player = document.querySelector('.html5-video-player');
    if (!player || player === observedPlayer) return;
    classObserver.disconnect();
    classObserver.observe(player, { attributes: true, attributeFilter: ['class'] });
    observedPlayer = player;
  }

  function scheduleTick() {
    setTimeout(function () {
      // Checked per tick, not once at install: this script is fixed when the
      // tab is created, but whether blocking applies is decided per
      // navigation – see `adblock::cosmetic::disable_script`.
      if (adSheet) adSheet.disabled = !!window.__driftAdblockOff || stuckAdFlag;
      if (!window.__driftAdblockOff) {
        watchPlayer();
        tick();
      }
      scheduleTick();
    }, document.hidden ? POLL_BACKGROUND_MS : POLL_ACTIVE_MS);
  }
  scheduleTick();
})();
"#;

/// What `webview_filter`'s skip-button poller evaluates on a YouTube tab: the
/// skip button's position (`c`), and whatever the self-check in
/// [`BLOCK_SCRIPT`] has queued since the last poll (`d`).
pub const POLL_EXPRESSION: &str = "({c: window.__adblockGetSkipCoords ? window.__adblockGetSkipCoords() : null, \
     d: window.__driftYtDrain ? window.__driftYtDrain() : null})";

/// The self-check journal, next to the app's own log.
const JOURNAL_FILE: &str = "youtube-adblock.log";
/// Past this the journal is rotated to `.old`, so it never grows unbounded.
const JOURNAL_MAX_BYTES: u64 = 1024 * 1024;
/// Largest single entry kept. The page writes these, so a page could send
/// anything; a real entry is a few hundred bytes.
const ENTRY_MAX_BYTES: usize = 4096;

/// Writes what [`BLOCK_SCRIPT`]'s self-check saw to the journal.
///
/// Each line is one JSON object: what got through (`kind`: `ad-shown`,
/// `ad-stuck`, `playback-blocked`, `enforcement-notice`, `unrequested-pause`,
/// `stitched-ad-skipped`), what the video's player response looked like, and
/// — added here — which uBO scriptlet release and how fresh a quick-fixes
/// list the browser was running at the time. Together those say whether the
/// fix is a rule uBO has not shipped yet, one we have not picked up, or a
/// change to this script.
pub fn record_self_check(app: &tauri::AppHandle, tab_id: Option<String>, events: Vec<serde_json::Value>) {
    use tauri::Manager;
    // Nothing from a private tab is written down, and the journal outlives
    // clearing history (it is not part of it).
    let private = tab_id.as_deref().is_some_and(|id| {
        app.state::<crate::state::browser_state::BrowserState>()
            .tabs
            .lock()
            .iter()
            .any(|t| t.id == id && t.incognito)
    });
    if private {
        return;
    }
    let Ok(log_dir) = app.path().app_log_dir() else {
        return;
    };
    let cache_dir = app.path().app_cache_dir().ok();
    tauri::async_runtime::spawn_blocking(move || {
        let ubo_release = cache_dir
            .as_deref()
            .and_then(super::scriptlet_updates::cached_tag);
        let quick_fixes_age_min = cache_dir
            .as_deref()
            .and_then(super::filter_lists::quick_fixes_age)
            .map(|age| age.as_secs() / 60);
        let lines: Vec<String> = events
            .into_iter()
            .take(20)
            .filter_map(|event| journal_line(event, tab_id.as_deref(), ubo_release.as_deref(), quick_fixes_age_min))
            .collect();
        for line in &lines {
            log::warn!("[youtube-adblock] {line}");
        }
        if let Err(err) = append_journal(&log_dir, &lines) {
            log::warn!("youtube-adblock journal not written: {err}");
        }
    });
}

fn journal_line(
    event: serde_json::Value,
    tab_id: Option<&str>,
    ubo_release: Option<&str>,
    quick_fixes_age_min: Option<u64>,
) -> Option<String> {
    let serde_json::Value::Object(mut entry) = event else {
        return None;
    };
    // Which video was being watched is a viewing history, kept in a file that
    // "clear history" does not touch. What the journal is for -- whether an ad
    // got through, and what the player response looked like -- does not need it.
    entry.remove("video");
    entry.insert("tab".into(), tab_id.into());
    entry.insert("uboScriptlets".into(), ubo_release.into());
    entry.insert("quickFixesAgeMin".into(), quick_fixes_age_min.into());
    let line = serde_json::to_string(&entry).ok()?;
    (line.len() <= ENTRY_MAX_BYTES).then_some(line)
}

fn append_journal(log_dir: &std::path::Path, lines: &[String]) -> std::io::Result<()> {
    use std::io::Write as _;
    if lines.is_empty() {
        return Ok(());
    }
    std::fs::create_dir_all(log_dir)?;
    let path = log_dir.join(JOURNAL_FILE);
    if std::fs::metadata(&path).is_ok_and(|m| m.len() > JOURNAL_MAX_BYTES) {
        let _ = std::fs::rename(&path, path.with_extension("old.log"));
    }
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)?;
    for line in lines {
        writeln!(file, "{line}")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn journal_lines_carry_the_versions_in_use() {
        let line = journal_line(
            serde_json::json!({"kind": "ad-shown", "video": "abc"}),
            Some("tab-1"),
            Some("1.75.0"),
            Some(42),
        )
        .expect("line");
        let parsed: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(parsed["kind"], "ad-shown");
        assert_eq!(parsed["tab"], "tab-1");
        assert_eq!(parsed["uboScriptlets"], "1.75.0");
        assert_eq!(parsed["quickFixesAgeMin"], 42);
    }

    /// The page writes these entries; only small objects are kept.
    #[test]
    fn oversized_or_non_object_entries_are_dropped() {
        assert!(journal_line(serde_json::json!("text"), None, None, None).is_none());
        let huge = "x".repeat(ENTRY_MAX_BYTES);
        assert!(journal_line(serde_json::json!({"kind": huge}), None, None, None).is_none());
    }

    #[test]
    fn the_journal_rotates_instead_of_growing() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join(JOURNAL_FILE);
        std::fs::write(&path, vec![b'x'; JOURNAL_MAX_BYTES as usize + 1]).unwrap();
        append_journal(dir.path(), &["{\"kind\":\"ad-shown\"}".to_string()]).unwrap();
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "{\"kind\":\"ad-shown\"}\n"
        );
        assert!(path.with_extension("old.log").exists());
    }

    /// Moving between videos inside YouTube fetches `/get_watch`, not
    /// `/player`; watching only `/player` left every video after the first
    /// one with its ads intact.
    #[test]
    fn every_endpoint_carrying_a_player_response_is_watched() {
        for endpoint in ["player", "get_watch", "reel\\/"] {
            assert!(
                BLOCK_SCRIPT.contains(endpoint),
                "BLOCK_SCRIPT no longer intercepts /youtubei/v1/{endpoint}"
            );
        }
        assert!(BLOCK_SCRIPT.contains("data.playerResponse"));
    }

    /// The self-check is drained through this expression; the names must
    /// match what the script defines.
    #[test]
    fn the_poll_expression_matches_the_script() {
        for name in ["__adblockGetSkipCoords", "__driftYtDrain"] {
            assert!(POLL_EXPRESSION.contains(name));
            assert!(BLOCK_SCRIPT.contains(&format!("window.{name} = function")));
        }
    }
}
