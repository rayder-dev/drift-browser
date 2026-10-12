(function () {
  var state = window.__driftTr;
  if (!state || state.watching) { return; }
  state.watching = true;
  state.pending = false;

  function markPending() {
    if (state.pending) { return; }
    state.pending = true;
  }

  // Coalesced rather than fired per mutation: a feed can produce hundreds of
  // records a second, and each pass is a round trip plus inference.
  var timer = null;
  function schedule() {
    if (timer !== null) { return; }
    timer = setTimeout(function () { timer = null; markPending(); }, 800);
  }

  try {
    new MutationObserver(schedule).observe(document.body || document.documentElement, {
      subtree: true, childList: true
    });
  } catch (e) { }

  // Scrolling reveals blocks the first pass skipped as far off-screen.
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule, { passive: true });
})();
