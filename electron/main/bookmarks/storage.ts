import path from "node:path";
import { readJson, writeAtomic } from "../storage/atomicFile";

// Port of src-tauri/src/bookmarks/storage.rs. Same file (bookmarks.json) and same shape.

export interface Bookmark {
  id: string;
  url: string;
  title: string;
  createdAt: number;
  hidden: boolean;
  folderId: string | null;
  updatedAt?: number;
}

let nextSuffix = 0;
const nextId = () => `${Date.now()}-${nextSuffix++}`;

/** Query parameters that change between visits to the same page and so never make a new bookmark. */
const VOLATILE_PARAMS = new Set([
  "index", "start_radio", "rv", "pp", "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
  "gclid", "fbclid", "yclid", "igshid", "mc_cid", "mc_eid", "si", "feature", "ab_channel",
]);

/**
 * The form of an address two bookmarks are compared by: no fragment, none of the volatile
 * query parameters, no bare trailing slash. Something that is not a URL is compared as typed.
 */
export function canonicalUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url.trim();
  }
  parsed.hash = "";
  const kept = [...parsed.searchParams].filter(([key]) => !VOLATILE_PARAMS.has(key.toLowerCase()));
  parsed.search = kept.length === 0 ? "" : new URLSearchParams(kept).toString();
  let out = parsed.toString();
  if (parsed.pathname === "/" && parsed.search === "") out = out.replace(/\/+$/, "");
  return out;
}

export class BookmarksStore {
  private items: Bookmark[];
  private readonly file: string;

  constructor(dataDir: string) {
    this.file = path.join(dataDir, "bookmarks.json");
    const raw = readJson<unknown>(this.file);
    this.items = Array.isArray(raw) ? raw.filter(isBookmark).map(normalize) : [];
  }

  list(): Bookmark[] {
    return this.items.map((b) => ({ ...b }));
  }

  /** Replaces everything with a merged list (used by sync). */
  replaceAll(merged: Bookmark[]): void {
    this.items = merged.map((b) => ({ ...b }));
    this.save();
  }

  /** Adds each (url, title) that is not already bookmarked; returns how many were added. */
  addMany(entries: Iterable<[string, string]>): number {
    const known = new Set(this.items.map((b) => canonicalUrl(b.url)));
    let added = 0;
    for (const [url, title] of entries) {
      const key = canonicalUrl(url);
      if (known.has(key)) continue;
      known.add(key);
      this.items.push(fresh(url, title));
      added++;
    }
    if (added > 0) this.save();
    return added;
  }

  add(url: string, title: string): Bookmark[] {
    const key = canonicalUrl(url);
    if (!this.items.some((b) => canonicalUrl(b.url) === key)) {
      this.items.push(fresh(url, title));
      this.save();
    }
    return this.list();
  }

  setHidden(urls: string[], hidden: boolean): Bookmark[] {
    const keys = new Set(urls.map(canonicalUrl));
    let changed = false;
    for (const b of this.items) {
      if (b.hidden !== hidden && keys.has(canonicalUrl(b.url))) {
        b.hidden = hidden;
        b.updatedAt = Date.now();
        changed = true;
      }
    }
    if (changed) this.save();
    return this.list();
  }

  renameByUrl(url: string, title: string): Bookmark[] {
    const t = title.trim();
    if (t !== "") {
      const key = canonicalUrl(url);
      let changed = false;
      for (const b of this.items) {
        if (canonicalUrl(b.url) === key && b.title !== t) {
          b.title = t;
          b.updatedAt = Date.now();
          changed = true;
        }
      }
      if (changed) this.save();
    }
    return this.list();
  }

  removeByUrl(url: string): Bookmark[] {
    const key = canonicalUrl(url);
    this.items = this.items.filter((b) => canonicalUrl(b.url) !== key);
    this.save();
    return this.list();
  }

  removeByUrls(urls: string[]): Bookmark[] {
    const keys = new Set(urls.map(canonicalUrl));
    const before = this.items.length;
    this.items = this.items.filter((b) => !keys.has(canonicalUrl(b.url)));
    if (this.items.length !== before) this.save();
    return this.list();
  }

  setFolder(urls: string[], folderId: string | null): Bookmark[] {
    const keys = new Set(urls.map(canonicalUrl));
    let changed = false;
    for (const b of this.items) {
      if (keys.has(canonicalUrl(b.url)) && b.folderId !== folderId) {
        b.folderId = folderId;
        b.updatedAt = Date.now();
        changed = true;
      }
    }
    if (changed) this.save();
    return this.list();
  }

  /** Takes every bookmark out of a folder that is being deleted. */
  clearFolder(folderId: string): Bookmark[] {
    let changed = false;
    for (const b of this.items) {
      if (b.folderId === folderId) {
        b.folderId = null;
        b.updatedAt = Date.now();
        changed = true;
      }
    }
    if (changed) this.save();
    return this.list();
  }

  /** Newest first, matching the query in URL or title, case-insensitively. */
  search(query: string, limit: number): Bookmark[] {
    const needle = query.toLowerCase();
    return this.items
      .filter((b) => needle === "" || b.url.toLowerCase().includes(needle) || b.title.toLowerCase().includes(needle))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit)
      .map((b) => ({ ...b }));
  }

  private save(): void {
    writeAtomic(this.file, JSON.stringify(this.items, null, 2));
  }
}

function fresh(url: string, title: string): Bookmark {
  const now = Date.now();
  return { id: nextId(), url, title, createdAt: now, hidden: false, folderId: null, updatedAt: now };
}

function isBookmark(v: unknown): v is Bookmark {
  const b = v as Bookmark;
  return typeof b === "object" && b !== null && typeof b.id === "string" && typeof b.url === "string" && typeof b.title === "string" && typeof b.createdAt === "number";
}

/** A stored row may lack the optional fields (older files); fill them as the Rust loader did. */
function normalize(b: Bookmark): Bookmark {
  const out: Bookmark = { ...b, hidden: b.hidden === true, folderId: typeof b.folderId === "string" ? b.folderId : null };
  if (typeof b.updatedAt !== "number") delete out.updatedAt;
  return out;
}
