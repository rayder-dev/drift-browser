import { useSyncExternalStore } from "react";
import { listen } from "./events";
import { requestThumbnail } from "./tauriApi";

interface ThumbnailEntry {
  dataUrl: string;
  capturedAt: number;
}

interface ThumbnailPayload {
  id: string;
  dataUrl: string;
}

// Reusable thumbnail cache: a module-level store (not React state) so every
// consumer — horizontal tabs, the vertical list, expanded previews — reads
// the same cached image without re-fetching, and captures pushed from Rust
// (see tab-thumbnail in src-tauri/src/commands/tabs.rs) update all of them
// at once.
const cache = new Map<string, ThumbnailEntry>();
const listeners = new Map<string, Set<() => void>>();
const recencyOrder: string[] = [];

const MAX_CACHED_THUMBNAILS = 30;
const STALE_AFTER_MS = 4000;

/** Moves `id` to the "most recently used" end of the eviction order.
 *
 * Ignores an id with nothing cached under it. `evictIfOverCapacity` walks
 * this list expecting every entry to name a cache row: an id in the order
 * but not the cache makes its `cache.delete` a no-op, so the loop moves on
 * and drops a *different*, genuinely recent, thumbnail to get back under
 * the cap. Since `subscribe` below touches on mount — before any capture
 * has arrived for that tab — that would be the common case, not a corner
 * one. */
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
  // A card mounting is this store's only signal that a thumbnail is being
  // *looked at*. Without it `recencyOrder` recorded nothing but capture
  // times, so eviction under pressure was first-in-first-out wearing an LRU
  // name: the tab whose preview was on screen right now could be the one
  // dropped, purely because its last capture happened to be the oldest.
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

let listening = false;
function ensureListening() {
  if (listening) return;
  listening = true;
  void listen<ThumbnailPayload>("tab-thumbnail", (event) => {
    setThumbnail(event.payload.id, event.payload.dataUrl);
  });
}

/** Discards cached thumbnails for tabs that are no longer open. */
export function evictClosedTabs(openTabIds: ReadonlySet<string>) {
  for (const id of Array.from(cache.keys())) {
    if (!openTabIds.has(id)) {
      cache.delete(id);
      const idx = recencyOrder.indexOf(id);
      if (idx !== -1) recencyOrder.splice(idx, 1);
      // Subscribers are told, like they are for every other mutation of this
      // store. Nothing observes it today (a closed tab's card unmounts on
      // its own), but a store that silently drops entries out from under
      // `useSyncExternalStore` is a stale-render bug waiting for the first
      // caller that keeps a subscription alive across an eviction.
      notify(id);
    }
  }
}

/** Live thumbnail for a tab, if one has been captured yet. */
export function useThumbnail(tabId: string): ThumbnailEntry | undefined {
  ensureListening();
  return useSyncExternalStore(
    (callback) => subscribe(tabId, callback),
    () => getSnapshot(tabId),
  );
}

/** Requests a fresh native capture only if the cached one is missing/stale — the "lazy load, don't stream continuously" rule. */
export function requestFreshIfStale(tabId: string) {
  const entry = cache.get(tabId);
  if (!entry || Date.now() - entry.capturedAt > STALE_AFTER_MS) {
    void requestThumbnail(tabId);
    return;
  }
  // Cached and fresh enough to reuse — but somebody just asked for it, which
  // is exactly the "recently used" this store evicts by.
  touch(tabId);
}
