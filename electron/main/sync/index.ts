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
import { absorbDerived, emptyTombstones, merge, prune, visitKey, type DevicePayload, type Snapshot, type Tombstones } from "./merge";

const PAYLOAD_VERSION = 1;
const SUBDIR = ["drift-sync", "v1"];
const EXTENSION = ".dsync";
const MAX_PEER_FILE_BYTES = 64 * 1024 * 1024;

export interface SyncReport {
  at: number;
  peers: number;
  unreadable: number;
  bookmarksAdded: number;
  bookmarksRemoved: number;
  foldersAdded: number;
  historyAdded: number;
}

interface Persisted {
  deviceId: string;
  published: Snapshot;
  tombstones: Tombstones;
  lastSyncAt: number;
}

export interface SyncDeps {
  bookmarks: { list(): Bookmark[]; replaceAll(items: Bookmark[]): void };
  folders: { list(): Folder[]; replaceAll(items: Folder[]): void };
  history: { all(): HistoryEntry[]; replaceAll(items: HistoryEntry[]): void };
  settings: () => { syncEnabled: boolean; syncFolder: string; syncPassphrase: string; syncIntervalMinutes: number; syncPassphraseUnreadable?: boolean };
  hiddenLockIsSet: () => boolean;
  changed: { bookmarks(): void; folders(): void; history(): void; finished(report: SyncReport): void };
  deviceName?: () => string;
  now?: () => number;
}

const newDeviceId = () => randomBytes(8).toString("hex");

function cleanSnapshot(raw: unknown): Snapshot {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Partial<Snapshot>;
  return {
    bookmarks: Array.isArray(r.bookmarks) ? r.bookmarks : [],
    folders: Array.isArray(r.folders) ? r.folders : [],
    history: Array.isArray(r.history) ? r.history : [],
  };
}

function cleanTombstones(raw: unknown): Tombstones {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Partial<Tombstones>;
  const table = (v: unknown): Record<string, number> => {
    const out: Record<string, number> = {};
    if (typeof v === "object" && v !== null && !Array.isArray(v)) for (const [k, at] of Object.entries(v)) if (typeof at === "number") out[k] = at;
    return out;
  };
  return { bookmarks: table(r.bookmarks), folders: table(r.folders), history: table(r.history) };
}

export class SyncState {
  private data: Persisted;
  private readonly file: string;
  private running: Promise<unknown> = Promise.resolve();

  constructor(dataDir: string) {
    this.file = path.join(dataDir, "sync_state.json");
    const raw = readJson<Partial<Persisted>>(this.file);
    this.data = {
      deviceId: typeof raw?.deviceId === "string" ? raw.deviceId : "",
      published: cleanSnapshot(raw?.published),
      tombstones: cleanTombstones(raw?.tombstones),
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

export function forgetPublishedState(dataDir: string): void {
  const file = path.join(dataDir, "sync_state.json");
  const raw = readJson<Partial<Persisted>>(file);
  if (typeof raw?.deviceId !== "string") return;
  writeAtomic(file, JSON.stringify({ deviceId: raw.deviceId, published: cleanSnapshot(null), tombstones: cleanTombstones(null), lastSyncAt: 0 }));
}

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

export async function decode(bytes: Buffer, passphrase: string): Promise<DevicePayload | null> {
  try {
    if (bytes.subarray(0, 8).toString() === "DRIFTBAK") {
      if (passphrase === "") return null;
      return asPayload(JSON.parse((await backupCrypto.open(passphrase, bytes)).toString("utf8")));
    }
    return asPayload(JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, "")));
  } catch {
    return null;
  }
}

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

export function withoutHidden(snapshot: Snapshot): Snapshot {
  const priv = new Set(snapshot.folders.filter((f) => f.hidden).map((f) => f.id));
  return {
    bookmarks: snapshot.bookmarks.filter((b) => !b.hidden && !(b.folderId !== null && b.folderId !== undefined && priv.has(b.folderId))),
    folders: snapshot.folders.filter((f) => !f.hidden),
    history: snapshot.history,
  };
}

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
const sameHistory = (a: HistoryEntry[], b: HistoryEntry[]) => {
  if (a.length !== b.length) return false;
  const theirs = new Set(b.map(visitKey));
  return a.every((e) => theirs.delete(visitKey(e)));
};
const sameSnapshot = (a: Snapshot, b: Snapshot) => sameBookmarks(a.bookmarks, b.bookmarks) && sameFolders(a.folders, b.folders) && sameHistory(a.history, b.history);

export function runSync(state: SyncState, deps: SyncDeps): Promise<SyncReport> {
  return state.exclusive(async () => {
    const { syncFolder, syncPassphrase: passphrase, syncPassphraseUnreadable } = deps.settings();
    if (syncPassphraseUnreadable) throw new Error("The sync password saved on this computer cannot be read here. Enter it again in the settings.");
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
    absorbDerived(tombstones, visible(state.published), current, now);
    prune(tombstones, now);

    const { peers, unreadable } = await readPeers(dir, deviceId, passphrase);
    for (const peer of peers) {
      peer.history = peer.history
        .filter((e) => typeof e?.url === "string" && Number.isFinite(e.visitedAt) && e.visitedAt > 0 && e.visitedAt <= now + 5 * 60_000 && isWebContent(e.url))
        .map((e) => (typeof e.title === "string" ? e : { ...e, title: "" }));
      peer.bookmarks = peer.bookmarks
        .filter((b) => typeof b?.url === "string" && typeof b.id === "string" && Number.isFinite(b.createdAt) && isNavigable(b.url))
        .map((b) => ({ ...b, title: typeof b.title === "string" ? b.title : "", hidden: b.hidden === true, folderId: typeof b.folderId === "string" ? b.folderId : null }));
      peer.folders = peer.folders
        .filter((f) => typeof f?.id === "string" && typeof f.name === "string" && Number.isFinite(f.createdAt))
        .map((f) => ({ ...f, hidden: f.hidden === true }));
      const limit = now + 5 * 60_000;
      const sane = (t: unknown): t is number => typeof t === "number" && Number.isFinite(t) && t > 0 && t <= limit;
      peer.bookmarks = peer.bookmarks.map((b) => ({ ...b, createdAt: Math.min(b.createdAt, limit), updatedAt: sane(b.updatedAt) ? b.updatedAt : undefined }));
      peer.folders = peer.folders.map((f) => ({ ...f, createdAt: Math.min(f.createdAt, limit), updatedAt: sane(f.updatedAt) ? f.updatedAt : undefined }));
      const kept = emptyTombstones();
      for (const kind of ["bookmarks", "folders", "history"] as const) {
        for (const [key, at] of Object.entries(peer.tombstones?.[kind] ?? {})) if (sane(at)) kept[kind][key] = at;
      }
      peer.tombstones = kept;
      if (withholdHidden) Object.assign(peer, withoutHidden(peer));
    }
    let result = merge(current, tombstones, peers, Number.MAX_SAFE_INTEGER);

    const latestFull = local();
    const latest = visible(latestFull);
    if (!sameSnapshot(latest, current)) {
      absorbDerived(result.tombstones, current, latest, now);
      const carrying: DevicePayload = { version: PAYLOAD_VERSION, deviceId, deviceName: "", updatedAt: now, ...result.snapshot, tombstones: result.tombstones };
      result = { ...merge(latest, result.tombstones, [carrying], Number.MAX_SAFE_INTEGER), stats: result.stats };
    }
    const merged = result.snapshot;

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
