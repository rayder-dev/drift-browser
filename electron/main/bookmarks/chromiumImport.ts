import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface ImportSource {
  id: string;
  label: string;
  count: number;
}
export interface ImportedBookmark {
  url: string;
  title: string;
}
export interface ImportedVisit {
  url: string;
  title: string;
  visitedAt: number;
}

const SOURCES: readonly (readonly [string, string, string])[] = [
  ["chrome", "Google Chrome", path.join("Google", "Chrome", "User Data")],
  ["edge", "Microsoft Edge", path.join("Microsoft", "Edge", "User Data")],
  ["brave", "Brave", path.join("BraveSoftware", "Brave-Browser", "User Data")],
  ["vivaldi", "Vivaldi", path.join("Vivaldi", "User Data")],
  ["opera", "Opera", path.join("Opera Software", "Opera Stable")],
];
const PROFILE_DIRS = ["Default", "Profile 1", "Profile 2", "Profile 3", "Profile 4"];
const HISTORY_LIMIT = 5000;
const WEBKIT_EPOCH_OFFSET_MS = 11_644_473_600_000;

function localAppData(): string | null {
  if (process.env.LOCALAPPDATA) return process.env.LOCALAPPDATA;
  return process.platform === "win32" ? null : path.join(os.homedir(), ".config");
}

export function collect(node: unknown, out: ImportedBookmark[], depth = 0): void {
  if (depth > 64) return;
  const n = node as { type?: string; url?: string; name?: string; children?: unknown[] };
  if (n?.type === "url") {
    const url = n.url ?? "";
    if (/^(https?:\/\/|javascript:)/i.test(url)) out.push({ url, title: n.name ?? url });
  } else if (n?.type === "folder" && Array.isArray(n.children)) {
    for (const child of n.children) collect(child, out, depth + 1);
  }
}

function rootOf(id: string): string | null {
  const base = (id === "opera" && process.env.APPDATA) || localAppData();
  const found = SOURCES.find(([sid]) => sid === id);
  return base && found ? path.join(base, found[2]) : null;
}

function profileDirs(root: string): string[] {
  try {
    const found = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^(Default|Profile \d+)$/.test(d.name))
      .map((d) => d.name);
    return found.length > 0 ? found : PROFILE_DIRS;
  } catch {
    return PROFILE_DIRS;
  }
}

const profileFiles = (root: string, file: string) => [path.join(root, file), ...profileDirs(root).map((p) => path.join(root, p, file))].filter((p) => existsSync(p));

export function readBookmarks(id: string, rootOverride?: string): ImportedBookmark[] {
  const root = rootOverride ?? rootOf(id);
  if (!root) return [];
  const seen = new Set<string>();
  const out: ImportedBookmark[] = [];
  for (const file of profileFiles(root, "Bookmarks")) {
    let json: { roots?: Record<string, unknown> };
    try {
      json = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    const found: ImportedBookmark[] = [];
    for (const rootNode of Object.values(json.roots ?? {})) collect(rootNode, found);
    for (const b of found) {
      if (seen.has(b.url)) continue;
      seen.add(b.url);
      out.push(b);
    }
  }
  return out;
}

let copies = 0;

function readHistoryFile(db: string): ImportedVisit[] {
  const copy = path.join(os.tmpdir(), `drift-history-import-${process.pid}-${copies++}.sqlite`);
  try {
    copyFileSync(db, copy);
    if (existsSync(`${db}-wal`)) copyFileSync(`${db}-wal`, `${copy}-wal`);
    const conn = new DatabaseSync(copy);
    try {
      const stmt = conn.prepare("SELECT urls.url AS url, urls.title AS title, visits.visit_time AS t FROM visits JOIN urls ON visits.url = urls.id ORDER BY visits.visit_time DESC LIMIT ?");
      stmt.setReadBigInts(true);
      const rows = stmt.all(BigInt(HISTORY_LIMIT)) as { url: string; title: string | null; t: bigint }[];
      return rows
        .map((r) => ({ url: r.url, title: r.title ?? "", visitedAt: Number(r.t / 1000n) - WEBKIT_EPOCH_OFFSET_MS }))
        .filter((v) => /^https?:\/\//.test(v.url) && v.visitedAt > 0);
    } finally {
      conn.close();
    }
  } catch {
    return [];
  } finally {
    for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(`${copy}${suffix}`, { force: true });
  }
}

export function readHistory(id: string, rootOverride?: string): ImportedVisit[] {
  const root = rootOverride ?? rootOf(id);
  return root ? profileFiles(root, "History").flatMap(readHistoryFile) : [];
}

export function availableSources(): ImportSource[] {
  return SOURCES.flatMap(([id, label]) => {
    const count = readBookmarks(id).length;
    return count > 0 ? [{ id, label, count }] : [];
  });
}
