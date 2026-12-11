(function () {
  if (window.__adblockYtInstalled) return;
  window.__adblockYtInstalled = true;

  var host = window.location.hostname;
  if (host !== 'www.youtube.com' && host !== 'youtube.com' && host !== 'm.youtube.com' &&
      host !== 'www.youtube-nocookie.com' && host !== 'youtube-nocookie.com') {
    return;
  }

  var diagQueue = [];
  var diagSeen = {};
  var diagLeft = 30;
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

  var blockedVideos = {};
  function noteBlocked(data) {
    try {
      var status = data.playabilityStatus;
      if (!status) return;
      if (status.status === 'OK') {
        var okId = (data.videoDetails && data.videoDetails.videoId) || watchedVideoId();
        if (okId) delete blockedVideos[okId];
        return;
      }
      var screen = JSON.stringify(status.errorScreen || {}) + ' ' + JSON.stringify(status.reason || '');
      if (!/nforcement/i.test(screen)) return;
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
    KNOWN_AD_KEYS.forEach(function (key) {
      if (key in data && typeof data[key] !== 'boolean') delete data[key];
    });
    try {
      var renderers = data.auxiliaryUi && data.auxiliaryUi.messageRenderers;
      if (renderers) delete renderers.enforcementMessageViewModel;
    } catch (e) {}
    return data;
  }

  function carriesPlayerData(url) {
    return typeof url === 'string' &&
      /\/youtubei\/v1\/(?:player|get_watch|reel\/)/.test(url);
  }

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
  var enforcementSeenAt = 0;
  var GUARDED_OPENING_SECONDS = 10;
  var lastUserInput = 0;
  ['pointerdown', 'keydown'].forEach(function (type) {
    document.addEventListener(type, function () { lastUserInput = Date.now(); }, true);
  });
  document.addEventListener('pause', function (event) {
    var video = event.target;
    if (!video || video.tagName !== 'VIDEO' || !video.closest || !video.closest('#movie_player')) return;
    var now = Date.now();
    if (now - lastUserInput < 1000 || video.dataset.driftPaused === '1' || video.ended || document.pictureInPictureElement === video) return;
    if (getAdState().isAdShowing) return;
    var guarded = now < enforcementGuardUntil ||
      (enforcementSeenAt > 0 && video.currentTime < GUARDED_OPENING_SECONDS);
    report('unrequested-pause', {
      videoSecond: Math.round(video.currentTime * 10) / 10,
      secondsSinceNotice: enforcementSeenAt ? Math.round((now - enforcementSeenAt) / 100) / 10 : null,
      resumed: guarded,
    });
    if (guarded) setTimeout(resumeVideo, 0);
  }, true);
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
    report('playback-blocked', {
      fromResponse: blockedVideos[id] || null,
      fromScreen: !!screen,
    });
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

  function nativeGetter(object, name) {
    for (var o = Object.getPrototypeOf(object); o; o = Object.getPrototypeOf(o)) {
      var found = Object.getOwnPropertyDescriptor(o, name);
      if (found) return found.get;
    }
    return undefined;
  }
  function stripOnRead(xhr, name) {
    var native = nativeGetter(xhr, name);
    if (!native) return;
    var seen;
    var clean;
    Object.defineProperty(xhr, name, {
      configurable: true,
      enumerable: true,
      get: function () {
        var raw = native.call(this);
        if (this.readyState !== 4 || !raw) return raw;
        if (raw === seen) return clean;
        seen = raw;
        clean = raw;
        try {
          if (typeof raw === 'string') {
            var data = JSON.parse(raw);
            stripPlayerData(data, 'xhr');
            clean = JSON.stringify(data);
          } else {
            stripPlayerData(raw, 'xhr');
          }
        } catch (e) {
        }
        return clean;
      },
    });
  }
  var originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    delete this.responseText;
    delete this.response;
    if (carriesPlayerData(String(url))) {
      stripOnRead(this, 'responseText');
      stripOnRead(this, 'response');
    }
    return originalOpen.apply(this, arguments);
  };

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

  function findSkipButton(player) {
    return player.querySelector(
      '.ytp-ad-skip-button, .ytp-skip-ad-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button-container button, [class*="skip-button"], [class*="ytp-ad-skip"]'
    );
  }

  function getAdState() {
    var player = document.querySelector('.html5-video-player');
    var isAdShowing =
      !!player && (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting'));
    return { player: player, isAdShowing: isAdShowing };
  }

  window.__adblockGetSkipCoords = function () {
    var state = getAdState();
    if (!state.isAdShowing || !state.player) return null;
    var el = findSkipButton(state.player);
    if (!el) return null;
    var rect = el.getBoundingClientRect();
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

    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(function (type) {
      try {
        var EventCtor = type.indexOf('pointer') === 0 ? PointerEvent : MouseEvent;
        el.dispatchEvent(new EventCtor(type, opts));
      } catch (e) {
      }
    });

    try {
      el.click();
    } catch (e) {
    }
  }

  var stuckAdFlag = false;

  function tick() {
    var state = getAdState();
    var video = state.player ? state.player.querySelector('video') : null;

    if (video) {
      try {
        skipStitchedAd(video, state.isAdShowing);
      } catch (e) {
      }
    }

    if (state.isAdShowing && state.player) {
      var skipButton = findSkipButton(state.player);
      if (skipButton) {
        simulateClick(skipButton);
      }
    }

    var MAX_FORCED_MS = 90000;
    var SETTLE_MS = 300;
    var now = Date.now();

    if (state.isAdShowing && video) {
      if (!video.__adblockForced) {
        report('ad-shown', {
          adDuration: isFinite(video.duration) ? Math.round(video.duration) : null,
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
        video.__adblockSrc = video.currentSrc;
        video.__adblockSrcAt = now;
        try {
          video.playbackRate = video.__adblockPrevRate || 1;
        } catch (e) {
        }
      }
      if (now - video.__adblockForcedAt > MAX_FORCED_MS) {
        video.__adblockForced = false;
        video.muted = video.__adblockPrevMuted;
        try {
          video.playbackRate = video.__adblockPrevRate || 1;
        } catch (e) {
        }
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
          }
          if (video.duration && isFinite(video.duration) && video.duration < 121 &&
              video.currentTime < video.duration - 0.3) {
            video.currentTime = Math.max(0, video.duration - 0.15);
          }
        }
      }
    } else {
      stuckAdFlag = false;
      if (video && video.__adblockForced) {
        video.__adblockForced = false;
        video.muted = video.__adblockPrevMuted;
        try {
          video.playbackRate = video.__adblockPrevRate || 1;
        } catch (e) {
        }
      }
    }
    if (adSheet) adSheet.disabled = !!window.__driftAdblockOff || stuckAdFlag;
  }

  var POLL_ACTIVE_MS = 150;
  var POLL_BACKGROUND_MS = 1000;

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
