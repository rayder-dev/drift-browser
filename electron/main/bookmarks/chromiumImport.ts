import { copyFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

// Port of src-tauri/src/bookmarks/chromium_import.rs: bookmarks and history of Chrome and the
// browsers built on it, read from their profile folders (only when the person asks to import).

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

/** [id, label, folder under the local app-data folder] */
const SOURCES: readonly (readonly [string, string, string])[] = [
  ["chrome", "Google Chrome", path.join("Google", "Chrome", "User Data")],
  ["edge", "Microsoft Edge", path.join("Microsoft", "Edge", "User Data")],
  ["brave", "Brave", path.join("BraveSoftware", "Brave-Browser", "User Data")],
  ["vivaldi", "Vivaldi", path.join("Vivaldi", "User Data")],
  ["opera", "Opera", path.join("Opera Software", "Opera Stable")],
];
const PROFILE_DIRS = ["Default", "Profile 1", "Profile 2", "Profile 3", "Profile 4"];
/** Most recent visits taken per profile: enough to be useful, not enough to flood the history. */
const HISTORY_LIMIT = 5000;
/** Chrome counts microseconds from 1601; this is the gap to 1970 in milliseconds. */
const WEBKIT_EPOCH_OFFSET_MS = 11_644_473_600_000;

function localAppData(): string | null {
  if (process.env.LOCALAPPDATA) return process.env.LOCALAPPDATA;
  // Linux and macOS keep browser profiles elsewhere; the profile lookup below just finds nothing there.
  return process.platform === "win32" ? null : path.join(os.homedir(), ".config");
}

/** Every address under a bookmarks tree: web pages and bookmarklets, not the source browser's own pages. */
export function collect(node: unknown, out: ImportedBookmark[]): void {
  const n = node as { type?: string; url?: string; name?: string; children?: unknown[] };
  if (n?.type === "url") {
    const url = n.url ?? "";
    if (/^(https?:\/\/|javascript:)/.test(url)) out.push({ url, title: n.name ?? url });
  } else if (n?.type === "folder" && Array.isArray(n.children)) {
    for (const child of n.children) collect(child, out);
  }
}

function rootOf(id: string): string | null {
  const base = localAppData();
  const found = SOURCES.find(([sid]) => sid === id);
  return base && found ? path.join(base, found[2]) : null;
}

const profileFiles = (root: string, file: string) => [path.join(root, file), ...PROFILE_DIRS.map((p) => path.join(root, p, file))].filter((p) => existsSync(p));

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
  // The browser may be running and holding the file; read a copy.
  const copy = path.join(os.tmpdir(), `drift-history-import-${process.pid}-${copies++}.sqlite`);
  try {
    copyFileSync(db, copy);
    const conn = new DatabaseSync(copy, { readOnly: true });
    try {
      const stmt = conn.prepare("SELECT urls.url AS url, urls.title AS title, visits.visit_time AS t FROM visits JOIN urls ON visits.url = urls.id ORDER BY visits.visit_time DESC LIMIT ?");
      // Chrome's times (microseconds since 1601) are beyond what a JavaScript number holds exactly.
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
    rmSync(copy, { force: true });
  }
}

export function readHistory(id: string, rootOverride?: string): ImportedVisit[] {
  const root = rootOverride ?? rootOf(id);
  return root ? profileFiles(root, "History").flatMap(readHistoryFile) : [];
}

/** The browsers on this computer that have something to import. */
export function availableSources(): ImportSource[] {
  return SOURCES.flatMap(([id, label]) => {
    const count = readBookmarks(id).length;
    return count > 0 ? [{ id, label, count }] : [];
  });
}
