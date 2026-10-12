import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as backupCrypto from "../backup/crypto";
import type { Folder } from "../bookmarks/folders";
import type { Bookmark } from "../bookmarks/storage";
import type { HistoryEntry } from "../history/storage";
import { isNavigable, isWebContent } from "../lib/urlPolicy";
import { readJson, writeAtomic } from "../storage/atomicFile";
import { absorbDerived, emptySnapshot, emptyTombstones, merge, prune, visitKey, type DevicePayload, type Snapshot, type Tombstones } from "./merge";

// Port of src-tauri/src/sync/mod.rs: keeping bookmarks and history the same on more than one machine.
//
// The transport is a folder (usually one Dropbox, OneDrive or Syncthing already replicates). Inside it,
// drift-sync/v1/<device-id>.dsync, and the rule that makes it work: a device writes only its own file and
// reads everyone else's. Nothing is written by two machines at once, so there is no locking and no
// conflict for the file system to resolve; genuine conflicts are resolved in merge.ts. Settings, cookies
// and sessions are not carried: they describe a machine, not a person. With a passphrase each device file
// is sealed like a backup, so the cloud provider holds ciphertext; without one the files are plain JSON.

/** Bumped only for a change an older build could not read correctly; files carrying anything else are skipped. */
const PAYLOAD_VERSION = 1;
/** Under the folder the person chose, so pointing sync at a directory that holds their own files does not scatter ours among them. */
const SUBDIR = ["drift-sync", "v1"];
const EXTENSION = ".dsync";
/** The largest peer file read: the folder is shared, and anyone who can write to it could otherwise fill memory every cycle. */
const MAX_PEER_FILE_BYTES = 64 * 1024 * 1024;

export interface SyncReport {
  at: number;
  /** Other devices whose file was found and could be read. */
  peers: number;
  /** Files present but unreadable (wrong passphrase, newer version, half-written): reported, because "3 devices, 1 unreadable" is the difference between working and silently not. */
  unreadable: number;
  bookmarksAdded: number;
  bookmarksRemoved: number;
  foldersAdded: number;
  historyAdded: number;
}

interface Persisted {
  deviceId: string;
  /** The state as this device last published it; the basis for deriving what was deleted since. */
  published: Snapshot;
  tombstones: Tombstones;
  lastSyncAt: number;
}

/** What sync needs from the rest of the browser. */
export interface SyncDeps {
  bookmarks: { list(): Bookmark[]; replaceAll(items: Bookmark[]): void };
  folders: { list(): Folder[]; replaceAll(items: Folder[]): void };
  history: { all(): HistoryEntry[]; replaceAll(items: HistoryEntry[]): void };
  settings: () => { syncEnabled: boolean; syncFolder: string; syncPassphrase: string; syncIntervalMinutes: number };
  /** Whether a password guards the hidden bookmarks. */
  hiddenLockIsSet: () => boolean;
  changed: { bookmarks(): void; folders(): void; history(): void; finished(report: SyncReport): void };
  deviceName?: () => string;
  now?: () => number;
}

/** A device id no other machine will pick. Random, not the hostname: two fresh installs can share one, and then each overwrites the other's file. */
const newDeviceId = () => randomBytes(8).toString("hex");

export class SyncState {
  private data: Persisted;
  private readonly file: string;
  /** Held across a whole sync so an interval tick and a button press cannot interleave. */
  private running: Promise<unknown> = Promise.resolve();

  constructor(dataDir: string) {
    this.file = path.join(dataDir, "sync_state.json");
    const raw = readJson<Partial<Persisted>>(this.file);
    this.data = {
      deviceId: typeof raw?.deviceId === "string" ? raw.deviceId : "",
      published: { ...emptySnapshot(), ...(raw?.published ?? {}) },
      tombstones: { ...emptyTombstones(), ...(raw?.tombstones ?? {}) },
      lastSyncAt: typeof raw?.lastSyncAt === "number" ? raw.lastSyncAt : 0,
    };
    if (this.data.deviceId === "") {
      this.data.deviceId = newDeviceId();
      this.save();
    }
  }

  get deviceId(): string {
    return this.data.deviceId;
  }
  get lastSyncAt(): number {
    return this.data.lastSyncAt;
  }
  get published(): Snapshot {
    return this.data.published;
  }
  get tombstones(): Tombstones {
    return this.data.tombstones;
  }

  record(published: Snapshot, tombstones: Tombstones, at: number): void {
    this.data = { ...this.data, published, tombstones, lastSyncAt: at };
    this.save();
  }

  /** Runs `job` after any sync already in flight. */
  exclusive<T>(job: () => Promise<T>): Promise<T> {
    const next = this.running.then(job, job);
    this.running = next.catch(() => undefined);
    return next;
  }

  private save(): void {
    writeAtomic(this.file, JSON.stringify(this.data));
  }
}

export const syncDir = (root: string): string => path.join(root, ...SUBDIR);

/** Sealed if a passphrase is set, plain JSON otherwise. */
export async function encode(payload: DevicePayload, passphrase: string): Promise<Buffer> {
  const json = Buffer.from(JSON.stringify(payload));
  return passphrase === "" ? json : backupCrypto.seal(passphrase, json);
}

function asPayload(v: unknown): DevicePayload | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Partial<DevicePayload>;
  if (typeof o.version !== "number" || typeof o.deviceId !== "string") return null;
  return {
    version: o.version,
    deviceId: o.deviceId,
    deviceName: typeof o.deviceName === "string" ? o.deviceName : "",
    updatedAt: typeof o.updatedAt === "number" ? o.updatedAt : 0,
    bookmarks: Array.isArray(o.bookmarks) ? o.bookmarks : [],
    folders: Array.isArray(o.folders) ? o.folders : [],
    history: Array.isArray(o.history) ? o.history : [],
    tombstones: { ...emptyTombstones(), ...(o.tombstones ?? {}) },
  };
}

/**
 * Which of the two forms a file is in is read off the bytes, not the setting: a passphrase turned on while
 * one device is offline leaves both forms in the folder for a while, and both should still be read.
 */
export async function decode(bytes: Buffer, passphrase: string): Promise<DevicePayload | null> {
  try {
    if (bytes.subarray(0, 8).toString() === "DRIFTBAK") {
      if (passphrase === "") return null;
      return asPayload(JSON.parse((await backupCrypto.open(passphrase, bytes)).toString("utf8")));
    }
    return asPayload(JSON.parse(bytes.toString("utf8")));
  } catch {
    return null;
  }
}

/** Reads every device file except this one. One that cannot be read is counted and skipped, never fatal. */
async function readPeers(dir: string, ownId: string, passphrase: string): Promise<{ peers: DevicePayload[]; unreadable: number }> {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return { peers: [], unreadable: 0 };
  }
  const peers: DevicePayload[] = [];
  let unreadable = 0;
  for (const name of names) {
    if (!name.endsWith(EXTENSION) || name.slice(0, -EXTENSION.length) === ownId) continue;
    const file = path.join(dir, name);
    let bytes: Buffer;
    try {
      if (fs.statSync(file).size > MAX_PEER_FILE_BYTES) throw new Error("too large");
      bytes = fs.readFileSync(file);
    } catch {
      unreadable++;
      continue;
    }
    const payload = await decode(bytes, passphrase);
    if (payload && payload.version === PAYLOAD_VERSION) peers.push(payload);
    else unreadable++;
  }
  return { peers, unreadable };
}

/**
 * `snapshot` without the hidden bookmarks, the private folders, and anything filed in one. They stay on
 * this machine when they are behind a password but the file would go out as plain JSON: the password was
 * given to the person, not to whoever holds the sync folder.
 */
export function withoutHidden(snapshot: Snapshot): Snapshot {
  const priv = new Set(snapshot.folders.filter((f) => f.hidden).map((f) => f.id));
  return {
    bookmarks: snapshot.bookmarks.filter((b) => !b.hidden && !(b.folderId !== null && b.folderId !== undefined && priv.has(b.folderId))),
    folders: snapshot.folders.filter((f) => !f.hidden),
    history: snapshot.history,
  };
}

/** `merged` with `local`'s hidden records added back, in the order the merge itself sorts, so the result is stable between syncs. */
export function withHiddenFrom(merged: Snapshot, local: Snapshot): Snapshot {
  const kept = withoutHidden(local);
  const keptBookmarks = new Set(kept.bookmarks.map((b) => b.id));
  const keptFolders = new Set(kept.folders.map((f) => f.id));
  const inMergeBookmarks = new Set(merged.bookmarks.map((b) => b.id));
  const inMergeFolders = new Set(merged.folders.map((f) => f.id));
  const byCreated = (a: { createdAt: number; id: string }, b: { createdAt: number; id: string }) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return {
    bookmarks: [...merged.bookmarks, ...local.bookmarks.filter((b) => !keptBookmarks.has(b.id) && !inMergeBookmarks.has(b.id))].sort(byCreated),
    folders: [...merged.folders, ...local.folders.filter((f) => !keptFolders.has(f.id) && !inMergeFolders.has(f.id))].sort(byCreated),
    history: merged.history,
  };
}

const sameBookmarks = (a: Bookmark[], b: Bookmark[]) =>
  a.length === b.length && a.every((x, i) => x.id === b[i].id && x.folderId === b[i].folderId && x.hidden === b[i].hidden && x.title === b[i].title && x.url === b[i].url);
const sameFolders = (a: Folder[], b: Folder[]) => a.length === b.length && a.every((x, i) => x.id === b[i].id && x.name === b[i].name && x.hidden === b[i].hidden);
/** By the visit's natural key: a title that differs only because a device saw the page mid-load is not a change. */
const sameHistory = (a: HistoryEntry[], b: HistoryEntry[]) => {
  if (a.length !== b.length) return false;
  const theirs = new Set(b.map(visitKey));
  return a.every((e) => theirs.delete(visitKey(e)));
};
const sameSnapshot = (a: Snapshot, b: Snapshot) => sameBookmarks(a.bookmarks, b.bookmarks) && sameFolders(a.folders, b.folders) && sameHistory(a.history, b.history);

/**
 * Runs one sync: derive what was deleted here, read every other device, merge, write the result back
 * locally and publish it. Errors only for things the person can act on (no folder, a folder that cannot be
 * written); an unreadable peer is a number in the report.
 */
export function runSync(state: SyncState, deps: SyncDeps): Promise<SyncReport> {
  return state.exclusive(async () => {
    const { syncFolder, syncPassphrase: passphrase } = deps.settings();
    const folder = syncFolder.trim();
    if (folder === "") throw new Error("Choose a folder to sync through first.");
    const dir = syncDir(folder);
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (e) {
      throw new Error(`That sync folder can't be written to: ${(e as Error).message}`);
    }

    const local = (): Snapshot => ({ bookmarks: deps.bookmarks.list(), folders: deps.folders.list(), history: deps.history.all() });
    const now = (deps.now ?? Date.now)();
    const deviceId = state.deviceId;
    const tombstones: Tombstones = { bookmarks: { ...state.tombstones.bookmarks }, folders: { ...state.tombstones.folders }, history: { ...state.tombstones.history } };

    const withholdHidden = passphrase === "" && deps.hiddenLockIsSet();
    const visible = (s: Snapshot) => (withholdHidden ? withoutHidden(s) : s);

    const currentFull = local();
    const current = visible(currentFull);
    // Compared like with like: a state published while sealed holds hidden records, and comparing it to a
    // plain-mode `current` would read every one of them as deleted.
    absorbDerived(tombstones, visible(state.published), current, now);
    prune(tombstones, now);

    const { peers, unreadable } = await readPeers(dir, deviceId, passphrase);
    // What another device's file says is no more trusted than a file imported by hand: without a passphrase
    // anyone with write access to the folder can write it, and a planted `javascript:` bookmark runs script
    // in the page it is clicked on. Filtered even with a passphrase: an unsealed file is still read then.
    for (const peer of peers) {
      peer.history = peer.history.filter((e) => typeof e?.url === "string" && isWebContent(e.url));
      peer.bookmarks = peer.bookmarks.filter((b) => typeof b?.url === "string" && isNavigable(b.url));
      if (withholdHidden) Object.assign(peer, withoutHidden(peer));
    }
    let result = merge(current, tombstones, peers, Number.MAX_SAFE_INTEGER);

    // Something changed here while the files were being read: merge again, so that is not overwritten.
    const latestFull = local();
    const latest = visible(latestFull);
    if (!sameSnapshot(latest, current)) {
      const carrying: DevicePayload = { version: PAYLOAD_VERSION, deviceId, deviceName: "", updatedAt: now, ...result.snapshot, tombstones: result.tombstones };
      result = { ...merge(latest, result.tombstones, [carrying], Number.MAX_SAFE_INTEGER), stats: result.stats };
    }
    const merged = result.snapshot;

    // What this machine holds afterwards: the merged state, and the hidden records that were never part of it put back untouched.
    const localResult = withholdHidden ? withHiddenFrom(merged, latestFull) : merged;
    if (!sameBookmarks(localResult.bookmarks, latestFull.bookmarks)) {
      deps.bookmarks.replaceAll(localResult.bookmarks);
      deps.changed.bookmarks();
    }
    if (!sameFolders(localResult.folders, latestFull.folders)) {
      deps.folders.replaceAll(localResult.folders);
      deps.changed.folders();
    }
    if (!sameHistory(localResult.history, latestFull.history)) {
      deps.history.replaceAll(localResult.history);
      deps.changed.history();
    }

    const payload: DevicePayload = { version: PAYLOAD_VERSION, deviceId, deviceName: (deps.deviceName ?? os.hostname)(), updatedAt: now, ...merged, tombstones: result.tombstones };
    try {
      writeAtomic(path.join(dir, `${deviceId}${EXTENSION}`), await encode(payload, passphrase));
    } catch (e) {
      throw new Error(`Couldn't write to the sync folder: ${(e as Error).message}`);
    }
    state.record(merged, result.tombstones, now);

    const report: SyncReport = {
      at: now,
      peers: peers.length,
      unreadable,
      bookmarksAdded: result.stats.bookmarksAdded,
      bookmarksRemoved: result.stats.bookmarksRemoved,
      foldersAdded: result.stats.foldersAdded,
      historyAdded: result.stats.historyAdded,
    };
    deps.changed.finished(report);
    return report;
  });
}

/**
 * Syncs on an interval for as long as the app is running. The settings are re-read every tick, so turning
 * sync on, off or changing the interval takes effect without a restart, and a disabled sync costs a wakeup
 * a minute and nothing else.
 */
export function startSyncInterval(state: SyncState, deps: SyncDeps): () => void {
  const tick = () => {
    const s = deps.settings();
    if (!s.syncEnabled || s.syncFolder.trim() === "") return;
    const due = state.lastSyncAt + Math.max(1, s.syncIntervalMinutes) * 60_000;
    if ((deps.now ?? Date.now)() < due) return;
    void runSync(state, deps).catch((e) => console.warn("sync failed:", (e as Error).message));
  };
  const timer = setInterval(tick, 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
