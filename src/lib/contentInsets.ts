import { useSyncExternalStore } from "react";

/** Pixels taken off the content area's right edge by whichever side panels
 * are open — the reading panel and the Insight panel, both of which Rust's
 * `content_size` (src-tauri/src/commands/tabs.rs) subtracts from the width
 * it gives a tab's native webview. */
export interface ContentInsets {
  right: number;
  /** An Insight panel docked to the left of the page. */
  left: number;
  /** An Insight panel docked below the page. */
  bottom: number;
}

const NONE: ContentInsets = { right: 0, left: 0, bottom: 0 };

// A module-level store rather than React state, for one structural reason:
// the values are computed in App.tsx (which owns the panels' open state)
// but also needed by `useSplitView`, which runs in TabSystemContext — App's
// *parent*. There is no prop or context path from a child back up, and
// hoisting the panel state into the provider would move a lot of unrelated
// reading-mode plumbing with it.
//
// Without this, `useSplitView` computed its content box as
// `window.innerWidth - sidebarInset` while App.tsx and Rust both also
// subtracted the open panel's width. That box is what turns
// `contentRectFor`'s fixed pixel gutter into a fraction, so with the Insight
// panel open on a 1440px window the gutter meant to be 4px came out at
// about 2.8 — the strip of real chrome the split-view dividers are grabbed
// by, quietly narrowed by a third.
let current: ContentInsets = NONE;
const listeners = new Set<() => void>();

function subscribe(callback: () => void) {
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
}

/** Publishes the current right-edge inset. Idempotent: an unchanged value
 * keeps the same object identity, so `useSyncExternalStore` sees no change
 * and nothing re-renders. */
export function setContentInsets(next: ContentInsets) {
  if (next.right === current.right && next.left === current.left && next.bottom === current.bottom) {
    return;
  }
  current = next.right === 0 && next.left === 0 && next.bottom === 0 ? NONE : next;
  listeners.forEach((cb) => cb());
}

export function useContentInsets(): ContentInsets {
  return useSyncExternalStore(subscribe, () => current);
}
