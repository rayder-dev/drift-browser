import { INJECTED } from "../injected";

export const COLLECT_SCRIPT = INJECTED.translationCollect;
export const REVERT_SCRIPT = INJECTED.translationRevert;
export const WATCH_SCRIPT = INJECTED.translationWatch;
export const PENDING_SCRIPT = INJECTED.translationPending;
export const SAMPLE_SCRIPT = INJECTED.translationSample;

export interface Block {
  id: number;
  html: string;
}

export function applyScript(payload: string): string {
  return `(function () {
  var state = window.__driftTr;
  if (!state) { return; }
  var items = ${payload};
  for (var i = 0; i < items.length; i++) {
    var el = state.blocks[items[i].id];
    if (!el || !el.parentNode) { continue; }
    if (!items[i].html) { continue; }
    try {
      el.innerHTML = items[i].html;
      if (el.__driftTrText) { el.setAttribute('title', el.__driftTrText); }
      el.setAttribute('data-drift-translated', '1');
    } catch (e) { }
  }
})();`;
}
