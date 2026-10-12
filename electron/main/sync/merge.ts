import { canonicalUrl, type Bookmark } from "../bookmarks/storage";
import type { Folder } from "../bookmarks/folders";
import type { HistoryEntry } from "../history/storage";

// Port of src-tauri/src/sync/merge.rs: reconciling what several machines each believe, without a server
// to arbitrate. Everything here is a pure function over values: nothing reads a file, locks anything or
// asks the clock; index.ts does that and hands the results in.
//
// Each device publishes everything it currently believes (a full state, not a journal of operations), so
// a state can be merged with any other, in any order, any number of times, and land in the same place.
// Two edits to one record are ordered by their timestamps and the later one is taken whole (last write
// wins). A deletion leaves a tombstone (id and when) that travels with the state and outranks any copy
// older than itself; tombstones are pruned after ninety days.

/** How long a deletion is remembered. */
export const TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export interface Snapshot {
  bookmarks: Bookmark[];
  folders: Folder[];
  history: HistoryEntry[];
}

/** Deletions, as id -> when it was deleted. A visit has no id: its key is the URL and the instant, joined by a tab. */
export interface Tombstones {
  bookmarks: Record<string, number>;
  folders: Record<string, number>;
  history: Record<string, number>;
}

/** One device's published state: the whole content of its file in the shared folder. */
export interface DevicePayload extends Snapshot {
  version: number;
  deviceId: string;
  /** Shown in the settings panel so a person can tell which machine is which; never used to identify anything. */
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

/** The key a visit is identified by, here and in `Tombstones.history`. */
export const visitKey = (e: HistoryEntry): string => `${e.url}\t${e.visitedAt}`;

/** UTF-8 byte order, the order the other build compares strings in (not UTF-16 code unit order). */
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

/** Drops deletions old enough that every device has long since applied them. */
export function prune(t: Tombstones, now: number): void {
  const cutoff = now - TOMBSTONE_TTL_MS;
  for (const kind of ["bookmarks", "folders", "history"] as const) {
    for (const [key, at] of Object.entries(t[kind])) if (at < cutoff) delete t[kind][key];
  }
}

/**
 * The deletions implied by what is here now versus what this device last published. Deriving them by
 * comparison keeps sync out of the bookmark and history code entirely: no call site had to learn that
 * sync exists. A record created and deleted between two syncs is invisible, which is right: no other
 * device ever heard of it.
 */
export function deriveTombstones(published: Snapshot, current: Snapshot, now: number): Tombstones {
  const out = emptyTombstones();
  const liveBookmarks = new Set(current.bookmarks.map((b) => b.id));
  for (const b of published.bookmarks) if (!liveBookmarks.has(b.id)) out.bookmarks[b.id] = now;
  const liveFolders = new Set(current.folders.map((f) => f.id));
  for (const f of published.folders) if (!liveFolders.has(f.id)) out.folders[f.id] = now;
  const liveVisits = new Set(current.history.map(visitKey));
  let oldestKept: number | undefined;
  for (const e of current.history) if (oldestKept === undefined || e.visitedAt < oldestKept) oldestKept = e.visitedAt;
  for (const e of published.history) {
    const key = visitKey(e);
    if (liveVisits.has(key)) continue;
    // A visit older than everything kept was trimmed by the history limit, not deleted.
    if (oldestKept !== undefined && e.visitedAt < oldestKept) continue;
    out.history[key] = now;
  }
  return out;
}

/** Folds the deletions derived from a comparison into `into`. */
export function absorbDerived(into: Tombstones, published: Snapshot, current: Snapshot, now: number): void {
  absorb(into, deriveTombstones(published, current, now));
}

const FIELD_SEP = "\u0001";
const bookmarkContent = (b: Bookmark) => [b.url, b.title, b.folderId ?? "", String(b.hidden)].join(FIELD_SEP);
const folderContent = (f: Folder) => `${f.name}${FIELD_SEP}${f.hidden}`;

/**
 * Keeps whichever of two records was changed last, breaking a tie on the records' own contents so that
 * two devices merging the same pair in opposite orders still agree (a maximum over a total order).
 */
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

/**
 * Merges this device's own state with every other device's, returning the state this device should now
 * hold. Everything is unioned before anything is dropped, so a deletion from a third device applies even
 * to a record only two others had.
 */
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
      if (!existing || Buffer.byteLength(existing.title) < Buffer.byteLength(e.title)) history.set(key, { ...e });
    }
  }

  for (const [id, b] of bookmarks) if ((tombstones.bookmarks[id] ?? -Infinity) >= changedAt(b)) bookmarks.delete(id);
  for (const [id, f] of folders) if ((tombstones.folders[id] ?? -Infinity) >= changedAt(f)) folders.delete(id);
  for (const key of [...history.keys()]) if (key in tombstones.history) history.delete(key);

  // Folders both devices made independently ("Work" on each) are one folder; bookmarks follow the keeper.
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
    }
    const key = canonicalUrl(bookmark.url);
    const index = seenUrls.get(key);
    if (index === undefined) {
      seenUrls.set(key, keptBookmarks.length);
      keptBookmarks.push(bookmark);
    } else {
      // The same page bookmarked on two devices: one bookmark, with the later edit's title and folder.
      const existing = keptBookmarks[index];
      const at = changedAt(bookmark);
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
