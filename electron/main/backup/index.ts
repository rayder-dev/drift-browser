import fs from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { writeAtomic } from "../storage/atomicFile";
import * as archive from "./archive";
import * as crypto from "./crypto";

export const INCLUDED: readonly string[] = [
  "bookmarks.json", "bookmark_folders.json", "downloads.json", "hidden_lock.json", "history.json",
  "newtab_shortcuts.json", "permissions.json", "saved_articles.json", "session.json", "settings.json",
  "tab_groups.json", "tab_stashes.json", "workspaces.json", "annotations.json", "notes.json",
  "translation_sites.json", "avatar.img", "avatar.type", "avatar.pos", "wallpaper.img", "wallpaper.type", "wallpaper.pos",
];

export const INCLUDED_DIRS: readonly string[] = ["plugins"];

const MANIFEST = ".drift-backup.json";

export interface Manifest {
  createdAt: number;
  appVersion: string;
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
  rollback: string;
}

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

const archivePath = (profileDir: string, file: string): string => path.relative(profileDir, file).split(path.sep).join("/");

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

export async function inspect(password: string, file: Buffer): Promise<Manifest> {
  return manifestOf(await entriesOf(password, file));
}

export function allowedPath(profileDir: string, name: string): string {
  const refuse = () => new Error(`That backup holds an unexpected file: “${name}”.`);
  const parts = name.split("/");
  if (parts.some((p) => p === "" || p === "." || p === ".." || p.includes("\\") || p.includes(":") || /[. ]$/.test(p))) throw refuse();
  const permitted = parts.length === 1 ? INCLUDED.includes(parts[0]) : INCLUDED_DIRS.includes(parts[0]);
  if (!permitted) throw refuse();
  const destination = path.join(profileDir, ...parts);
  if (!destination.startsWith(profileDir + path.sep)) throw refuse();
  return destination;
}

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

const ROLLBACK_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

export function sweepOldRollbacks(profileDir: string): void {
  try {
    for (const name of fs.readdirSync(profileDir)) {
      const stamp = /^replaced-(\d+)$/.exec(name);
      if (stamp && Date.now() - Number(stamp[1]) > ROLLBACK_KEEP_MS) fs.rmSync(path.join(profileDir, name), { recursive: true, force: true });
    }
  } catch {
    void 0;
  }
}

export async function restore(profileDir: string, password: string, file: Buffer): Promise<Restored> {
  const entries = await entriesOf(password, file);
  const manifest = manifestOf(entries);

  const writable: [string, Buffer][] = [];
  for (const entry of entries) {
    if (entry.path === MANIFEST) continue;
    const destination = allowedPath(profileDir, entry.path);
    writable.push([destination, entry.path === "plugins/registry.json" ? disarmPluginRegistry(entry.data) : entry.data]);
  }

  sweepOldRollbacks(profileDir);
  const rollbackName = `replaced-${Date.now()}`;
  const rollback = path.join(profileDir, rollbackName);
  fs.mkdirSync(rollback, { recursive: true });
  moveAside(profileDir, rollback);
  try {
    for (const [destination, data] of writable) {
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      writeAtomic(destination, data);
    }
  } catch (e) {
    for (const name of [...INCLUDED, ...INCLUDED_DIRS]) {
      fs.rmSync(path.join(profileDir, name), { recursive: true, force: true });
      const aside = path.join(rollback, name);
      if (fs.existsSync(aside)) fs.renameSync(aside, path.join(profileDir, name));
    }
    fs.rmSync(rollback, { recursive: true, force: true });
    throw new Error(`Couldn’t write the restored files, so nothing was changed: ${(e as Error).message}`);
  }
  return { manifest, files: writable.length, rollback: rollbackName };
}
