(function () {
  if (window.__driftSuspension) return;

  var invoke = function (cmd, args) {
    try {
      return window.__DRIFT__.core.invoke("plugin:page-bridge|" + cmd, args);
    } catch (e) {
      return Promise.resolve();
    }
  };

  var lastAudio = false;
  var everPlayed = false;
  var frameName = window === window.top ? 'top' : Math.random().toString(36).slice(2, 12);
  function deepMedia(root, out) {
    try {
      var found = root.querySelectorAll('video, audio');
      for (var i = 0; i < found.length; i++) out.push(found[i]);
      var all = root.querySelectorAll('*');
      for (var j = 0; j < all.length; j++) {
        if (all[j].shadowRoot) deepMedia(all[j].shadowRoot, out);
      }
    } catch (e) { }
    return out;
  }
  var lastActive = false;
  var lastFloating = false;
  function checkAudio(deep) {
    var floating = !!document.pictureInPictureElement;
    var media = deep === true ? deepMedia(document, []) : document.querySelectorAll('video, audio');
    var playing = false;
    var active = false;
    for (var i = 0; i < media.length; i++) {
      var el = media[i];
      if (el.paused || el.ended) continue;
      active = true;
      if (!el.muted && el.volume > 0) {
        playing = true;
        break;
      }
    }
    if (playing !== lastAudio || (active && !lastActive) || floating !== lastFloating) {
      lastAudio = playing;
      lastActive = active;
      lastFloating = floating;
      everPlayed = everPlayed || playing || active;
      invoke('report_tab_audio', { playing: playing, everPlayed: everPlayed, floating: floating, frame: frameName });
    } else {
      lastActive = active;
    }
  }
  ['play', 'pause', 'volumechange', 'ended', 'emptied', 'enterpictureinpicture', 'leavepictureinpicture'].forEach(function (evt) {
    document.addEventListener(evt, function () { checkAudio(false); }, true);
  });
  window.addEventListener('pagehide', function () {
    if (!lastAudio && !lastActive && !lastFloating) return;
    lastAudio = false;
    lastActive = false;
    lastFloating = false;
    invoke('report_tab_audio', { playing: false, everPlayed: everPlayed, floating: false, frame: frameName });
  });

  var audioCheckQueued = false;
  function queueAudioCheck() {
    if (audioCheckQueued) return;
    audioCheckQueued = true;
    var run = function () {
      audioCheckQueued = false;
      checkAudio(false);
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(run);
    } else {
      setTimeout(run, 100);
    }
  }
  new MutationObserver(queueAudioCheck).observe(document, {
    childList: true,
    subtree: true,
  });
  setInterval(function () { checkAudio(true); }, 5000);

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
    var counts = {};
    var fields = document.querySelectorAll('input, textarea, select');
    for (var i = 0; i < fields.length; i++) {
      var el = fields[i];
      if (!el.name && !el.id) continue;
      if (el.type === 'password' || el.type === 'file' || el.type === 'hidden') continue;
      var key = el.name || el.id;
      var at = Object.prototype.hasOwnProperty.call(counts, key) ? counts[key] + 1 : 0;
      counts[key] = at;
      if (el.type === 'checkbox' || el.type === 'radio') {
        values.push([key, el.checked, 'checked', at]);
      } else {
        values.push([key, el.value, 'value', at]);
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
