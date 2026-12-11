import { randomBytes } from "node:crypto";
import path from "node:path";
import { readJson, writeAtomic } from "../storage/atomicFile";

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
const nextId = () => `${Date.now()}-${nextSuffix++}-${randomBytes(3).toString("hex")}`;

const VOLATILE_PARAMS = new Set([
  "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
  "gclid", "fbclid", "yclid", "igshid", "mc_cid", "mc_eid", "si",
]);

const YOUTUBE_PARAMS = new Set(["index", "start_radio", "rv", "pp", "feature", "ab_channel"]);

export function canonicalUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url.trim();
  }
  if (!/^#[/!]/.test(parsed.hash)) parsed.hash = "";
  const youtube = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/.test(parsed.hostname.toLowerCase());
  const kept = parsed.search
    .slice(1)
    .split("&")
    .filter((piece) => {
      if (piece === "") return false;
      const raw = piece.split("=", 1)[0];
      let key = raw;
      try {
        key = decodeURIComponent(raw);
      } catch {
        void 0;
      }
      key = key.toLowerCase();
      return !(VOLATILE_PARAMS.has(key) || (youtube && YOUTUBE_PARAMS.has(key)));
    });
  parsed.search = kept.length === 0 ? "" : `?${kept.join("&")}`;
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

  replaceAll(merged: Bookmark[]): void {
    this.items = merged.map((b) => ({ ...b }));
    this.save();
  }

  addMany(entries: Iterable<[string, string]>): number {
    const known = new Set(this.items.map((b) => canonicalUrl(b.url)));
    let added = 0;
    for (const [url, title] of entries) {
      if (url.length > MAX_URL_LEN) continue;
      const key = canonicalUrl(url);
      if (known.has(key)) continue;
      known.add(key);
      this.items.push(fresh(url, title));
      added++;
    }
    if (added > 0) this.save();
    return added;
  }

  add(url: string, title: string, includeHidden = true): Bookmark[] {
    const key = canonicalUrl(url);
    if (!this.items.some((b) => canonicalUrl(b.url) === key && (includeHidden || !b.hidden))) {
      this.items.push(fresh(url, title));
      this.save();
    }
    return this.list();
  }

  setHidden(urls: string[], hidden: boolean): Bookmark[] {
    const keys = new Set(urls.map(canonicalUrl));
    return this.setHiddenIf((b) => keys.has(canonicalUrl(b.url)), hidden);
  }

  setHiddenIf(match: (b: Bookmark) => boolean, hidden: boolean): Bookmark[] {
    let changed = false;
    for (const b of this.items) {
      if (b.hidden !== hidden && match(b)) {
        b.hidden = hidden;
        b.updatedAt = Date.now();
        changed = true;
      }
    }
    if (changed) this.save();
    return this.list();
  }

  renameByUrl(url: string, title: string, includeHidden = true): Bookmark[] {
    const t = title.trim();
    if (t !== "") {
      const key = canonicalUrl(url);
      let changed = false;
      for (const b of this.items) {
        if (canonicalUrl(b.url) === key && b.title !== t && (includeHidden || !b.hidden)) {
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

  removeByUrls(urls: string[], includeHidden = true): Bookmark[] {
    const keys = new Set(urls.map(canonicalUrl));
    return this.removeIf((b) => keys.has(canonicalUrl(b.url)) && (includeHidden || !b.hidden));
  }

  removeIf(doomed: (b: Bookmark) => boolean): Bookmark[] {
    const before = this.items.length;
    this.items = this.items.filter((b) => !doomed(b));
    if (this.items.length !== before) this.save();
    return this.list();
  }

  setFolder(urls: string[], folderId: string | null, includeHidden = true): Bookmark[] {
    const keys = new Set(urls.map(canonicalUrl));
    let changed = false;
    for (const b of this.items) {
      if (keys.has(canonicalUrl(b.url)) && (includeHidden || !b.hidden) && b.folderId !== folderId) {
        b.folderId = folderId;
        b.updatedAt = Date.now();
        changed = true;
      }
    }
    if (changed) this.save();
    return this.list();
  }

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

const MAX_TITLE_LEN = 2000;
const MAX_URL_LEN = 8192;

function fresh(url: string, title: string): Bookmark {
  const now = Date.now();
  return { id: nextId(), url, title: title.length > MAX_TITLE_LEN ? title.slice(0, MAX_TITLE_LEN) : title, createdAt: now, hidden: false, folderId: null, updatedAt: now };
}

function isBookmark(v: unknown): v is Bookmark {
  const b = v as Bookmark;
  return typeof b === "object" && b !== null && typeof b.id === "string" && typeof b.url === "string";
}

function normalize(b: Bookmark): Bookmark {
  const out: Bookmark = {
    ...b,
    title: typeof b.title === "string" ? b.title : b.url,
    createdAt: typeof b.createdAt === "number" ? b.createdAt : 0,
    hidden: b.hidden === true,
    folderId: typeof b.folderId === "string" ? b.folderId : null,
  };
  if (typeof b.updatedAt !== "number") delete out.updatedAt;
  return out;
}
