import { canonicalUrl, type Bookmark } from "../bookmarks/storage";
import type { Folder } from "../bookmarks/folders";
import type { HistoryEntry } from "../history/storage";

export const TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export interface Snapshot {
  bookmarks: Bookmark[];
  folders: Folder[];
  history: HistoryEntry[];
}

export interface Tombstones {
  bookmarks: Record<string, number>;
  folders: Record<string, number>;
  history: Record<string, number>;
}

export interface DevicePayload extends Snapshot {
  version: number;
  deviceId: string;
  deviceName: string;
  updatedAt: number;
  tombstones: Tombstones;
}

export interface MergeStats {
  bookmarksAdded: number;
  bookmarksRemoved: number;
  foldersAdded: number;
  historyAdded: number;
}

export const emptySnapshot = (): Snapshot => ({ bookmarks: [], folders: [], history: [] });
export const emptyTombstones = (): Tombstones => ({ bookmarks: {}, folders: {}, history: {} });

export const visitKey = (e: HistoryEntry): string => `${e.url}\t${e.visitedAt}`;

export function compareBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

export const changedAt = (r: { createdAt: number; updatedAt?: number }): number => r.updatedAt ?? r.createdAt;

function absorb(into: Tombstones, other: Tombstones): void {
  for (const kind of ["bookmarks", "folders", "history"] as const) {
    for (const [key, at] of Object.entries(other[kind] ?? {})) {
      const existing = into[kind][key];
      if (existing === undefined || at > existing) into[kind][key] = at;
    }
  }
}

export function prune(t: Tombstones, now: number): void {
  const cutoff = now - TOMBSTONE_TTL_MS;
  for (const kind of ["bookmarks", "folders", "history"] as const) {
    for (const [key, at] of Object.entries(t[kind])) if (at < cutoff) delete t[kind][key];
  }
}

export function deriveTombstones(published: Snapshot, current: Snapshot, now: number): Tombstones {
  const out = emptyTombstones();
  const liveBookmarks = new Set(current.bookmarks.map((b) => b.id));
  for (const b of published.bookmarks) if (!liveBookmarks.has(b.id)) out.bookmarks[b.id] = Math.max(now, changedAt(b) + 1);
  const liveFolders = new Set(current.folders.map((f) => f.id));
  for (const f of published.folders) if (!liveFolders.has(f.id)) out.folders[f.id] = Math.max(now, changedAt(f) + 1);
  const liveVisits = new Set(current.history.map(visitKey));
  for (const e of published.history) {
    const key = visitKey(e);
    if (!liveVisits.has(key)) out.history[key] = now;
  }
  return out;
}

export function absorbDerived(into: Tombstones, published: Snapshot, current: Snapshot, now: number): void {
  absorb(into, deriveTombstones(published, current, now));
}

const FIELD_SEP = "\u0001";
const bookmarkContent = (b: Bookmark) => [b.url, b.title, b.folderId ?? "", String(b.hidden)].join(FIELD_SEP);
const folderContent = (f: Folder) => `${f.name}${FIELD_SEP}${f.hidden}`;

function keepLater<T>(map: Map<string, T>, key: string, candidate: T, rank: (t: T) => [number, string]): void {
  const existing = map.get(key);
  if (existing !== undefined) {
    const [ea, eb] = rank(existing);
    const [ca, cb] = rank(candidate);
    if (ea > ca || (ea === ca && compareBytes(eb, cb) >= 0)) return;
  }
  map.set(key, candidate);
}

const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
const byCreated = <T extends { id: string; createdAt: number }>(a: T, b: T) => a.createdAt - b.createdAt || compareBytes(a.id, b.id);

export function merge(local: Snapshot, localTombstones: Tombstones, remotes: readonly DevicePayload[], historyCap: number): { snapshot: Snapshot; tombstones: Tombstones; stats: MergeStats } {
  const tombstones: Tombstones = { bookmarks: { ...localTombstones.bookmarks }, folders: { ...localTombstones.folders }, history: { ...localTombstones.history } };
  for (const r of remotes) absorb(tombstones, r.tombstones ?? emptyTombstones());

  const bookmarks = new Map<string, Bookmark>();
  const folders = new Map<string, Folder>();
  const history = new Map<string, HistoryEntry>();
  for (const snap of [local, ...remotes]) {
    for (const b of snap.bookmarks ?? []) keepLater(bookmarks, b.id, { ...b }, (x) => [changedAt(x), bookmarkContent(x)]);
    for (const f of snap.folders ?? []) keepLater(folders, f.id, { ...f }, (x) => [changedAt(x), folderContent(x)]);
    for (const e of snap.history ?? []) {
      const key = visitKey(e);
      const existing = history.get(key);
      const title = typeof e.title === "string" ? e.title : "";
      if (!existing || Buffer.byteLength(existing.title) < Buffer.byteLength(title)) history.set(key, { ...e, title });
    }
  }

  for (const [id, b] of bookmarks) if ((tombstones.bookmarks[id] ?? -Infinity) >= changedAt(b)) bookmarks.delete(id);
  for (const [id, f] of folders) if ((tombstones.folders[id] ?? -Infinity) >= changedAt(f)) folders.delete(id);
  for (const key of [...history.keys()]) if (key in tombstones.history) history.delete(key);

  const sortedFolders = [...folders.values()].sort(byCreated);
  const folderAlias = new Map<string, string>();
  const keptFolders: Folder[] = [];
  for (const folder of sortedFolders) {
    const twin = keptFolders.find((k) => k.hidden === folder.hidden && asciiLower(k.name) === asciiLower(folder.name));
    if (twin) folderAlias.set(folder.id, twin.id);
    else keptFolders.push(folder);
  }

  const keptBookmarks: Bookmark[] = [];
  const seenUrls = new Map<string, number>();
  for (const bookmark of [...bookmarks.values()].sort(byCreated)) {
    if (bookmark.folderId) {
      const kept = folderAlias.get(bookmark.folderId);
      if (kept) bookmark.folderId = kept;
      else if (tombstones.folders[bookmark.folderId] !== undefined && !keptFolders.some((f) => f.id === bookmark.folderId)) bookmark.folderId = null;
    }
    const key = `${bookmark.hidden}\n${canonicalUrl(bookmark.url)}`;
    const index = seenUrls.get(key);
    if (index === undefined) {
      seenUrls.set(key, keptBookmarks.length);
      keptBookmarks.push(bookmark);
    } else {
      const existing = keptBookmarks[index];
      const at = changedAt(bookmark);
      if (bookmark.id !== existing.id && (tombstones.bookmarks[bookmark.id] ?? -Infinity) < at + 1) tombstones.bookmarks[bookmark.id] = at + 1;
      if (at > changedAt(existing)) {
        existing.title = bookmark.title;
        existing.folderId = bookmark.folderId;
        existing.hidden = bookmark.hidden;
        existing.updatedAt = at;
      }
    }
  }

  let merged = [...history.values()].sort((a, b) => a.visitedAt - b.visitedAt || compareBytes(a.url, b.url));
  if (merged.length > historyCap) merged = merged.slice(merged.length - historyCap);

  const localBookmarkIds = new Set(local.bookmarks.map((b) => b.id));
  const keptBookmarkIds = new Set(keptBookmarks.map((b) => b.id));
  const localFolderIds = new Set(local.folders.map((f) => f.id));
  const localVisits = new Set(local.history.map(visitKey));
  const stats: MergeStats = {
    bookmarksAdded: keptBookmarks.filter((b) => !localBookmarkIds.has(b.id)).length,
    bookmarksRemoved: local.bookmarks.filter((b) => !keptBookmarkIds.has(b.id)).length,
    foldersAdded: keptFolders.filter((f) => !localFolderIds.has(f.id)).length,
    historyAdded: merged.filter((e) => !localVisits.has(visitKey(e))).length,
  };
  return { snapshot: { bookmarks: keptBookmarks, folders: keptFolders, history: merged }, tombstones, stats };
}
