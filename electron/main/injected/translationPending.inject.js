(function () {
  var state = window.__driftTr;
  if (!state || !state.pending) { return false; }
  state.pending = false;
  return true;
})()
