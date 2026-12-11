import { useSyncExternalStore } from "react";

export interface ContentInsets {
  right: number;
  left: number;
  bottom: number;
}

const NONE: ContentInsets = { right: 0, left: 0, bottom: 0 };

let current: ContentInsets = NONE;
const listeners = new Set<() => void>();

function subscribe(callback: () => void) {
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
}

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
