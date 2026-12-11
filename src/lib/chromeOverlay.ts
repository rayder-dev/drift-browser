import { useSyncExternalStore } from "react";

export interface ChromeOverlayRect {
  extraTop: number;
  top: number;
  left: number;
  right: number;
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

export function setChromeOverlayOpen(id: string, rect: ChromeOverlayRect | false) {
  const next = rect && rect.extraTop > 0 ? rect : undefined;
  const prev = openOverlays.get(id);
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

export function useChromeOverlayRect(): ChromeOverlayRect | null {
  return useSyncExternalStore(subscribe, getSnapshot);
}
