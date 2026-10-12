import { useEffect, useState } from "react";

/**
 * True once the window's launch transition has had a moment to settle —
 * false for a brief window right after mount.
 *
 * The chrome's `data-tauri-drag-region` strips (WindowControls.tsx's
 * `.dragRegion`, VerticalTabList.tsx's `.header`) are watched by Tauri's own
 * injected `drag.js`, which listens for `mousedown` anywhere in the document
 * and, if it lands on a drag region, hands the window off to the OS's native
 * non-client move loop (`start_dragging` -> `WM_NCLBUTTONDOWN`/`HTCAPTION`
 * on Windows). Unlike an ordinary DOM event, that loop is genuinely modal at
 * the OS message-pump level: while it's running, *no* window gets any other
 * input, not just the one being dragged.
 *
 * `reveal_main_window` (src-tauri/src/commands/window.rs) takes the window
 * from hidden straight through maximize -> show -> focus. A stray or
 * replayed mousedown landing during that transition can start the move loop
 * without a mouseup the OS recognizes as its end — which, from the user's
 * side, looks exactly like every button in the chrome going dead right
 * after launch, intermittently, with no further clicks doing anything until
 * the app is restarted. Not marking the strips as drag regions until this
 * has had a moment to settle closes that window: the cost is the titlebar
 * being briefly non-draggable, which nobody notices — dragging a window by
 * its titlebar the instant it appears isn't a thing anyone does.
 */
export function useDragRegionArmed(delayMs = 500): boolean {
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), delayMs);
    return () => clearTimeout(timer);
  }, [delayMs]);

  return armed;
}
