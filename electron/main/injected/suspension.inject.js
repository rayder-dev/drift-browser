(function () {
  if (window.__driftSuspension) return;

  var invoke = function (cmd, args) {
    try {
      return window.__TAURI__.core.invoke("plugin:page-bridge|" + cmd, args);
    } catch (e) {
      return Promise.resolve();
    }
  };

  var lastAudio = false;
  // Sticky for the life of this document: once a tab has made a sound, the
  // media panel keeps listing it so it can be started again after being
  // paused. Pages that merely contain a <video> nobody ever started never
  // set it, which is what keeps that panel a list of things making noise
  // rather than a list of every page with a player on it.
  var everPlayed = false;
  function checkAudio() {
    var media = document.querySelectorAll('video, audio');
    var playing = false;
    for (var i = 0; i < media.length; i++) {
      var el = media[i];
      if (!el.paused && !el.ended && !el.muted && el.volume > 0) {
        playing = true;
        break;
      }
    }
    if (playing !== lastAudio) {
      lastAudio = playing;
      everPlayed = everPlayed || playing;
      // Only the top document speaks for the tab: a frame's report would
      // overwrite the page's own, so players inside frames are left to the
      // engine's signal.
      if (window !== window.top) return;
      invoke('report_tab_audio', { playing: playing, everPlayed: everPlayed });
    }
  }
  ['play', 'pause', 'volumechange', 'ended', 'emptied'].forEach(function (evt) {
    document.addEventListener(evt, checkAudio, true);
  });

  // Coalesce mutation-driven checks. Observing the whole document subtree
  // means this fires for *every* DOM mutation, and checkAudio runs a full
  // querySelectorAll over the document each time – on a feed-style SPA that
  // mutates continuously (YouTube, Twitter) that was burning measurable CPU
  // in every tab, all the time. Media elements appearing is not urgent, so
  // batching to one check per animation frame is indistinguishable in
  // behaviour while collapsing mutation storms into a single pass.
  var audioCheckQueued = false;
  function queueAudioCheck() {
    if (audioCheckQueued) return;
    audioCheckQueued = true;
    var run = function () {
      audioCheckQueued = false;
      checkAudio();
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(run);
    } else {
      setTimeout(run, 100);
    }
  }
  // This script runs at document-create time, before the page has even an
  // <html> element – on every document, not only the about:blank
  // placeholder – so the document itself is what is watched: observing
  // `document.documentElement` threw there, and guarding it meant the
  // observer was never set up at all.
  new MutationObserver(queueAudioCheck).observe(document, {
    childList: true,
    subtree: true,
  });
  setInterval(checkAudio, 5000);

  var dirty = false;
  function markDirty() {
    if (dirty) return;
    dirty = true;
    invoke('report_tab_dirty', { dirty: true });
  }
  document.addEventListener('input', markDirty, true);
  document.addEventListener('change', markDirty, true);
  document.addEventListener('submit', function () {
    if (!dirty) return;
    dirty = false;
    invoke('report_tab_dirty', { dirty: false });
  }, true);

  function captureFormValues() {
    var values = [];
    var fields = document.querySelectorAll('input, textarea, select');
    for (var i = 0; i < fields.length; i++) {
      var el = fields[i];
      if (!el.name && !el.id) continue;
      if (el.type === 'password' || el.type === 'file') continue;
      var key = el.name || el.id;
      if (el.type === 'checkbox' || el.type === 'radio') {
        values.push([key, el.checked, 'checked']);
      } else {
        values.push([key, el.value, 'value']);
      }
    }
    return values;
  }

  window.__driftSuspension = {
    capture: function () {
      var snapshot = {
        scrollY: window.scrollY,
        scrollX: window.scrollX,
        formValues: captureFormValues(),
      };
      invoke('save_tab_snapshot', { data: JSON.stringify(snapshot) });
    },
  };
})();
