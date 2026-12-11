(function () {
  var state = window.__driftTr;
  if (!state) { return; }
  try { if (window.__driftTrWatchStop) { window.__driftTrWatchStop(); } } catch (e) { }
  for (var i = 0; i < state.blocks.length; i++) {
    var el = state.blocks[i];
    if (el && el.__driftTrOriginal !== undefined) {
      try {
        el.innerHTML = el.__driftTrOriginal;
        if (el.__driftTrTitle !== undefined && el.__driftTrTitle !== null) { el.setAttribute('title', el.__driftTrTitle); } else { el.removeAttribute('title'); }
        el.removeAttribute('data-drift-translated');
      } catch (e) { }
      delete el.__driftTrId;
      delete el.__driftTrTitle;
      delete el.__driftTrOriginal;
      delete el.__driftTrText;
    }
  }
  window.__driftTr = { blocks: [], seq: 0 };
})();
