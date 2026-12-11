(function () {
  if (window.__driftMedia) return;

  var rate = null;
  var volume = null;
  var observing = false;
  var applying = false;

  function media() {
    try {
      return document.querySelectorAll('video, audio');
    } catch (e) {
      return [];
    }
  }

  function collectDeep(root, out) {
    try {
      var found = root.querySelectorAll('video, audio');
      for (var i = 0; i < found.length; i++) out.push(found[i]);
      var all = root.querySelectorAll('*');
      for (var j = 0; j < all.length; j++) {
        if (all[j].shadowRoot) collectDeep(all[j].shadowRoot, out);
      }
    } catch (e) { }
    return out;
  }

  function applyTo(element) {
    if (!element) return;
    try {
      if (rate !== null && !element.__driftAdSpedUp && element.playbackRate !== rate) {
        element.playbackRate = rate;
      }
      if (volume !== null && Math.abs(element.volume - volume) > 0.001) {
        applying = true;
        element.volume = volume;
        applying = false;
      }
    } catch (e) { }
  }

  function applyAll(deep) {
    var elements = deep === true ? collectDeep(document, []) : media();
    for (var i = 0; i < elements.length; i++) applyTo(elements[i]);
  }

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

  function resetAll(property, neutral) {
    var elements = collectDeep(document, []);
    for (var i = 0; i < elements.length; i++) {
      var element = elements[i];
      try {
        if (property === 'playbackRate' && element.__driftAdSpedUp) continue;
        if (Math.abs(element[property] - neutral) < 0.001) continue;
        applying = true;
        element[property] = neutral;
        applying = false;
      } catch (e) { }
    }
  }

  function startObserving() {
    if (observing || !document.documentElement) return;
    observing = true;
    setInterval(function () { if (rate !== null || volume !== null) applyAll(true); }, 3000);

    try {
      new MutationObserver(queueApplyAll).observe(document.documentElement, {
        childList: true,
        subtree: true
      });
    } catch (e) { }

    ['play', 'loadedmetadata', 'ratechange'].forEach(function (type) {
      document.addEventListener(type, function (event) { applyTo(event.target); }, true);
    });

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
        applyAll(true);
      },
      setVolume: function (value) {
        var next =
          typeof value === 'number' && value >= 0 && value <= 1 ? value : null;
        var cleared = volume !== null && next === null;
        volume = next;
        startObserving();
        if (cleared) resetAll('volume', 1);
        applyAll(true);
      },
      rateForRestore: function () {
        return rate === null ? 1 : rate;
      }
    }),
    writable: false,
    enumerable: false,
    configurable: false
  });
})();
