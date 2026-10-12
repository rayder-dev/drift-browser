(function () {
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
})();