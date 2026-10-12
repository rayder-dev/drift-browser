// An expanded tab preview that extends below chrome_height needs *some* of
// the content area's top strip to paint into — that area is normally
// covered by the native content webview, a separate child HWND Rust
// positions at (0, chrome_height) which always sits on top of the
// transparent chrome webview there (see
// src-tauri/src/state/browser_state.rs::layout_metrics and the
// set_content_overlay command in tabs.rs).
//
// (The theme switcher and overflow menu used to register here too, but now
// render into their own dedicated always-on-top "overlay" webview instead —
// see lib/tauriApi.ts's showOverlay/hideOverlay — since a genuinely separate
// native window doesn't need any of this.)
//
// Rather than hiding that webview outright (which blanks out whatever's
// playing underneath for as long as the preview is open) or moving it
// (which visibly shifts the page), the preview registers the exact viewport
// rectangle it occupies; App.tsx has Rust clip a matching notch out of the
// content webview's own top-left corner so the preview shows through
// without the page moving or the whole webview blanking. Registering the
// full rect (not just a height) keeps that notch no bigger than the preview
// itself, instead of a full-width band.
import { useSyncExternalStore } from "react";

export interface ChromeOverlayRect {
  /** How far past chrome_height (in CSS px) this overlay's bottom edge reaches. */
  extraTop: number;
  /** Viewport y the notch starts at; 0 = the content webview's top edge. */
  top: number;
  left: number;
  right: number;
  /** Corner radius of the hole, to match the panel's own: a square hole shows
   * the chrome's dark backing in the corners of a rounded card. */
  radius: number;
}

const openOverlays = new Map<string, ChromeOverlayRect>();
const listeners = new Set<() => void>();

let cachedSnapshot: ChromeOverlayRect | null = null;
let dirty = true;

function notify() {
  dirty = true;
  for (const listener of listeners) listener();
}

/**
 * Registers (or clears) the viewport rect this overlay's rendered menu
 * needs reserved past chrome_height. Pass the rect while the overlay is
 * open, or `false` once it's closed.
 */
export function setChromeOverlayOpen(id: string, rect: ChromeOverlayRect | false) {
  const next = rect && rect.extraTop > 0 ? rect : undefined;
  const prev = openOverlays.get(id);
  // Registered again while its own release was waiting (a re-measure closes
  // and reopens in one go): the release is off. Left running, it removed the
  // notch under a preview that was still open, and the page covered it a
  // moment after it appeared.
  const waiting = next ? pendingRelease.get(id) : undefined;
  if (waiting !== undefined) {
    window.clearTimeout(waiting);
    pendingRelease.delete(id);
  }
  if (
    next === prev ||
    (next && prev && next.extraTop === prev.extraTop && next.top === prev.top && next.radius === prev.radius && next.left === prev.left && next.right === prev.right)
  ) {
    return;
  }
  if (next === undefined) {
    // Released a beat late. Sweeping from one tab preview to the next closed
    // one and opened the other a moment apart, and the notch in the page was
    // removed and cut again in between: two native resizes and a page flash
    // per tab passed over.
    if (!pendingRelease.has(id)) {
      pendingRelease.set(
        id,
        window.setTimeout(() => {
          pendingRelease.delete(id);
          if (openOverlays.delete(id)) notify();
        }, RELEASE_DELAY_MS),
      );
    }
    return;
  }
  // A new rect replaces any that were only waiting to go: the notch moves in
  // one step instead of being removed and cut again.
  for (const [waitingId, timer] of pendingRelease) {
    window.clearTimeout(timer);
    openOverlays.delete(waitingId);
  }
  pendingRelease.clear();
  openOverlays.set(id, next);
  notify();
}

const RELEASE_DELAY_MS = 90;
const pendingRelease = new Map<string, number>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function computeSnapshot(): ChromeOverlayRect | null {
  let result: ChromeOverlayRect | null = null;
  for (const rect of openOverlays.values()) {
    if (!result) {
      result = { ...rect };
    } else {
      result.extraTop = Math.max(result.extraTop, rect.extraTop);
      result.top = Math.min(result.top, rect.top);
      // Several panels share one rectangle that is bigger than any of them, so
      // no corner of it can follow a single panel's.
      result.radius = 0;
      result.left = Math.min(result.left, rect.left);
      result.right = Math.max(result.right, rect.right);
    }
  }
  return result;
}

function getSnapshot(): ChromeOverlayRect | null {
  if (dirty) {
    cachedSnapshot = computeSnapshot();
    dirty = false;
  }
  return cachedSnapshot;
}

/** The union rect of every currently-open overlay, or `null` if none are open. */
export function useChromeOverlayRect(): ChromeOverlayRect | null {
  return useSyncExternalStore(subscribe, getSnapshot);
}
