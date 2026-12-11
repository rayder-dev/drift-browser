import { useSyncExternalStore } from "react";
import { listen } from "./events";
import { requestThumbnail } from "./ipcApi";

interface ThumbnailEntry {
  dataUrl: string;
  capturedAt: number;
}

interface ThumbnailPayload {
  id: string;
  dataUrl: string;
}

const cache = new Map<string, ThumbnailEntry>();
const listeners = new Map<string, Set<() => void>>();
const recencyOrder: string[] = [];

const MAX_CACHED_THUMBNAILS = 30;
const STALE_AFTER_MS = 4000;

function touch(id: string) {
  if (!cache.has(id)) return;
  const idx = recencyOrder.indexOf(id);
  if (idx !== -1) recencyOrder.splice(idx, 1);
  recencyOrder.push(id);
}

function evictIfOverCapacity() {
  while (cache.size > MAX_CACHED_THUMBNAILS) {
    const oldest = recencyOrder.shift();
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function notify(id: string) {
  listeners.get(id)?.forEach((cb) => cb());
}

function setThumbnail(id: string, dataUrl: string) {
  cache.set(id, { dataUrl, capturedAt: Date.now() });
  touch(id);
  evictIfOverCapacity();
  notify(id);
}

function subscribe(id: string, callback: () => void) {
  touch(id);
  let set = listeners.get(id);
  if (!set) {
    set = new Set();
    listeners.set(id, set);
  }
  set.add(callback);
  return () => {
    set!.delete(callback);
    if (set!.size === 0) listeners.delete(id);
  };
}

function getSnapshot(id: string): ThumbnailEntry | undefined {
  return cache.get(id);
}

let knownOpen: Set<string> | null = null;

let listening = false;
function ensureListening() {
  if (listening) return;
  listening = true;
  void listen<ThumbnailPayload>("tab-thumbnail", (event) => {
    if (knownOpen && !knownOpen.has(event.payload.id)) return;
    setThumbnail(event.payload.id, event.payload.dataUrl);
  });
}

export function evictClosedTabs(openTabIds: ReadonlySet<string>) {
  knownOpen = new Set(openTabIds);
  for (const id of Array.from(cache.keys())) {
    if (!openTabIds.has(id)) {
      cache.delete(id);
      const idx = recencyOrder.indexOf(id);
      if (idx !== -1) recencyOrder.splice(idx, 1);
      notify(id);
    }
  }
}

export function useThumbnail(tabId: string): ThumbnailEntry | undefined {
  ensureListening();
  return useSyncExternalStore(
    (callback) => subscribe(tabId, callback),
    () => getSnapshot(tabId),
  );
}

export function requestFreshIfStale(tabId: string) {
  const entry = cache.get(tabId);
  if (!entry || Date.now() - entry.capturedAt > STALE_AFTER_MS) {
    void requestThumbnail(tabId);
    return;
  }
  touch(tabId);
}
