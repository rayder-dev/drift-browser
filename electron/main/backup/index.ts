import fs from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { writeAtomic } from "../storage/atomicFile";
import * as archive from "./archive";
import * as crypto from "./crypto";

// Port of src-tauri/src/backup/mod.rs: everything a person has in this browser, in one encrypted file.
// In: the profile's own JSON files, the wallpaper and avatar, installed plugins. Out, deliberately: the
// engine's own storage (cookies, sessions, caches: encrypted against the account that wrote them and
// most of a gigabyte) and the salvage copies of unreadable settings.
//
// The allowlist is the security boundary. A restore writes files using names taken from a file that came
// from somewhere else; the defence is not a traversal check but INCLUDED: an entry whose name is not one
// this module put in is refused, so a name cannot escape a directory it was never allowed to leave.

/**
 * The profile's own files, by exact name. Absent on purpose: page_index.json (a derived cache, the
 * largest file by far), sync_state.json (describes THIS device's place in a sync folder) and the
 * directories of installed code and refetchable caches.
 */
export const INCLUDED: readonly string[] = [
  "bookmarks.json", "bookmark_folders.json", "downloads.json", "hidden_lock.json", "history.json",
  "newtab_shortcuts.json", "permissions.json", "saved_articles.json", "session.json", "settings.json",
  "tab_groups.json", "tab_stashes.json", "workspaces.json", "annotations.json", "notes.json",
  "translation_sites.json", "avatar.img", "avatar.type", "avatar.pos", "wallpaper.img", "wallpaper.type", "wallpaper.pos",
];

/** Directories carried whole: installed plugins, their registry and what each has stored. */
export const INCLUDED_DIRS: readonly string[] = ["plugins"];

/** Where the manifest sits inside the archive; not in INCLUDED, so a restore reads it without ever writing it. */
const MANIFEST = ".drift-backup.json";

export interface Manifest {
  /** Milliseconds since the epoch, formatted wherever it is shown. */
  createdAt: number;
  /** The version of Drift that wrote it. */
  appVersion: string;
  /** The profile's name at the time, shown before a restore so nobody overwrites "Work" with "Personal". */
  profileName: string;
  fileCount: number;
}

export interface Summary {
  files: number;
  bytes: number;
}

export interface Restored {
  manifest: Manifest;
  files: number;
  /** The folder (inside the profile) the replaced data was moved into. */
  rollback: string;
}

/** Files under a directory, depth first. Symbolic links are not followed: a link would pull whatever it points at into the backup. */
function collectDir(dir: string, into: string[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) collectDir(p, into);
    else if (e.isFile()) into.push(p);
  }
}

function includedPaths(profileDir: string): string[] {
  const found = INCLUDED.map((n) => path.join(profileDir, n)).filter((p) => fs.statSync(p, { throwIfNoEntry: false })?.isFile());
  for (const dir of INCLUDED_DIRS) collectDir(path.join(profileDir, dir), found);
  return found;
}

/** What a backup of this profile would hold, counted rather than guessed. */
export function summary(profileDir: string): Summary {
  let files = 0;
  let bytes = 0;
  for (const p of includedPaths(profileDir)) {
    const st = fs.statSync(p, { throwIfNoEntry: false });
    if (st) {
      files++;
      bytes += st.size;
    }
  }
  return { files, bytes };
}

/** The archive path for a file inside the profile: relative and "/" separated, so a backup from Windows restores on anything. */
const archivePath = (profileDir: string, file: string): string => path.relative(profileDir, file).split(path.sep).join("/");

/** Builds the whole file: archive, compressed, encrypted. */
export async function create(profileDir: string, profileName: string, password: string, appVersion: string): Promise<Buffer> {
  const entries: archive.Entry[] = [];
  for (const file of includedPaths(profileDir)) {
    const name = archivePath(profileDir, file);
    try {
      entries.push({ path: name, data: fs.readFileSync(file) });
    } catch (e) {
      throw new Error(`Couldn’t read ${name}: ${(e as Error).message}`);
    }
  }
  const manifest: Manifest = { createdAt: Date.now(), appVersion, profileName, fileCount: entries.length };
  entries.unshift({ path: MANIFEST, data: Buffer.from(JSON.stringify(manifest)) });
  const packed = archive.pack(entries);
  if (packed.length > archive.MAX_TOTAL_BYTES) {
    throw new Error(`This profile is too large to back up (${Math.floor(packed.length / 1_000_000)} MB, over the ${Math.floor(archive.MAX_TOTAL_BYTES / 1_000_000)} MB limit).`);
  }
  return crypto.seal(password, gzipSync(packed));
}

function inflate(bytes: Buffer): Buffer {
  try {
    // One byte past the limit, so "exactly the limit" and "cut off at the limit" can be told apart.
    return gunzipSync(bytes, { maxOutputLength: archive.MAX_TOTAL_BYTES + 1 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") throw new Error("That backup is larger than this app will restore.");
    throw new Error(`That backup’s contents can’t be read: ${(e as Error).message}`);
  }
}

async function entriesOf(password: string, file: Buffer): Promise<archive.Entry[]> {
  const out = inflate(await crypto.open(password, file));
  if (out.length > archive.MAX_TOTAL_BYTES) throw new Error("That backup is larger than this app will restore.");
  return archive.unpack(out);
}

function manifestOf(entries: archive.Entry[]): Manifest {
  const entry = entries.find((e) => e.path === MANIFEST);
  if (!entry) throw new Error("That backup is missing its contents list.");
  try {
    const m = JSON.parse(entry.data.toString("utf8")) as Manifest;
    if (typeof m.createdAt !== "number" || typeof m.profileName !== "string") throw new Error("shape");
    return { createdAt: m.createdAt, appVersion: String(m.appVersion ?? ""), profileName: m.profileName, fileCount: Number(m.fileCount ?? 0) };
  } catch (e) {
    throw new Error(`That backup’s contents list can’t be read: ${(e as Error).message}`);
  }
}

/** Reads a backup without changing anything, so the screen can say whose it was and when before it is opened over somebody's data. */
export async function inspect(password: string, file: Buffer): Promise<Manifest> {
  return manifestOf(await entriesOf(password, file));
}

/**
 * Where an archive entry may be written, or an error naming what was refused. Two independent checks:
 * the name is one this module puts in backups, and every component is an ordinary name (no "..", no
 * root, no drive letter, no separator smuggled inside a component).
 */
export function allowedPath(profileDir: string, name: string): string {
  const refuse = () => new Error(`That backup holds an unexpected file: “${name}”.`);
  const parts = name.split("/");
  if (parts.some((p) => p === "" || p === "." || p === ".." || p.includes("\\") || p.includes(":"))) throw refuse();
  const permitted = parts.length === 1 ? INCLUDED.includes(parts[0]) : INCLUDED_DIRS.includes(parts[0]);
  if (!permitted) throw refuse();
  const destination = path.join(profileDir, ...parts);
  if (!destination.startsWith(profileDir + path.sep)) throw refuse();
  return destination;
}

/** The plugin registry with every plugin switched off and no permission held: they come back installed and off. */
export function disarmPluginRegistry(data: Buffer): Buffer {
  try {
    const registry = JSON.parse(data.toString("utf8")) as { installed?: unknown };
    if (!registry || !Array.isArray(registry.installed)) return data;
    for (const plugin of registry.installed) {
      if (plugin && typeof plugin === "object") Object.assign(plugin, { enabled: false, grantedPermissions: [] });
    }
    return Buffer.from(JSON.stringify(registry));
  } catch {
    return data;
  }
}

/** Moves the profile's current data into `rollback`, all of it or none. Aside, not away. */
function moveAside(profileDir: string, rollback: string): void {
  const moved: string[] = [];
  for (const name of [...INCLUDED, ...INCLUDED_DIRS]) {
    const existing = path.join(profileDir, name);
    if (!fs.existsSync(existing)) continue;
    try {
      fs.renameSync(existing, path.join(rollback, name));
      moved.push(name);
    } catch (e) {
      for (const done of moved) fs.renameSync(path.join(rollback, done), path.join(profileDir, done));
      fs.rmSync(rollback, { recursive: true, force: true });
      throw new Error(`Couldn’t set aside the old ${name}, so nothing was changed: ${(e as Error).message}`);
    }
  }
}

/**
 * Replaces the profile's data with the backup's. Everything is decrypted, checked and held in memory
 * before a single existing file is touched, and what is replaced is moved aside rather than deleted: a
 * restore that fails halfway either has not started or can be undone by hand.
 */
export async function restore(profileDir: string, password: string, file: Buffer): Promise<Restored> {
  const entries = await entriesOf(password, file);
  const manifest = manifestOf(entries);

  const writable: [string, Buffer][] = [];
  for (const entry of entries) {
    if (entry.path === MANIFEST) continue;
    const destination = allowedPath(profileDir, entry.path);
    writable.push([destination, entry.path === "plugins/registry.json" ? disarmPluginRegistry(entry.data) : entry.data]);
  }

  const rollbackName = `replaced-${Date.now()}`;
  const rollback = path.join(profileDir, rollbackName);
  fs.mkdirSync(rollback, { recursive: true });
  moveAside(profileDir, rollback);
  for (const [destination, data] of writable) {
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    writeAtomic(destination, data);
  }
  return { manifest, files: writable.length, rollback: rollbackName };
}
