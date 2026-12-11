(function () {
  var state = window.__driftTr;
  if (!state || state.watching) { return; }
  state.watching = true;
  state.pending = false;

  function markPending() {
    if (state.pending) { return; }
    state.pending = true;
  }

  var timer = null;
  function schedule() {
    if (timer !== null) { return; }
    timer = setTimeout(function () { timer = null; markPending(); }, 800);
  }

  var observer = null;
  try {
    observer = new MutationObserver(schedule);
    observer.observe(document.body || document.documentElement, {
      subtree: true, childList: true
    });
  } catch (e) { }

  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule, { passive: true });

  Object.defineProperty(window, '__driftTrWatchStop', {
    configurable: true,
    enumerable: false,
    writable: true,
    value: function () {
      if (observer) { observer.disconnect(); }
      if (timer !== null) { clearTimeout(timer); timer = null; }
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    }
  });
})();
