import path from "node:path";
import { cancelDeferred, readJson, writeAtomic, writeJsonDeferred } from "../storage/atomicFile";

// Port of src-tauri/src/page_index/storage.rs. Same file (page_index.json), same shape: the opening
// text of the pages visited, so "where did I read that" can be answered. Substring search over a
// bounded corpus, no index engine.

/** Characters of a page kept. */
export const MAX_TEXT_CHARS = 8000;
/** Pages kept, oldest dropped first. */
export const MAX_PAGES = 1500;
/** Characters of context returned either side of a hit. */
const SNIPPET_RADIUS = 70;
const MAX_TITLE_CHARS = 512;

export interface IndexedPage {
  url: string;
  title: string;
  text: string;
  indexedAt: number;
}
export interface PageTextHit {
  url: string;
  title: string;
  /** Context around the match, with an ellipsis on whichever side was cut. */
  snippet: string;
  indexedAt: number;
}

/** A window of text around a match, cut on whole characters (code points, not UTF-16 halves). */
export function snippetAround(text: string, matchStart: number, matchLen: number): string {
  const chars = Array.from(text);
  const start = Math.max(0, matchStart - SNIPPET_RADIUS);
  const end = Math.min(chars.length, matchStart + matchLen + SNIPPET_RADIUS);
  let out = "";
  if (start > 0) out += "… ";
  out += chars.slice(start, end).join("").trim();
  if (end < chars.length) out += " …";
  return out;
}

/**
 * Case-insensitive substring match, as (start, length) in characters of the original text.
 * Lowercasing can change a string's length ("İ" becomes two characters), so every character is
 * lowercased on its own and remembers which original character it came from.
 */
export function findCaseInsensitive(haystack: string, needle: string): { start: number; length: number } | null {
  const lower = (text: string) => {
    const chars: string[] = [];
    const origin: number[] = [];
    let i = 0;
    for (const c of text) {
      for (const l of Array.from(c.toLowerCase())) {
        chars.push(l);
        origin.push(i);
      }
      i++;
    }
    return { chars, origin };
  };
  const n = lower(needle).chars;
  if (n.length === 0) return null;
  const h = lower(haystack);
  if (n.length > h.chars.length) return null;
  const first = n[0];
  outer: for (let at = 0; at <= h.chars.length - n.length; at++) {
    if (h.chars[at] !== first) continue;
    for (let k = 1; k < n.length; k++) if (h.chars[at + k] !== n[k]) continue outer;
    const start = h.origin[at];
    return { start, length: h.origin[at + n.length - 1] - start + 1 };
  }
  return null;
}

function clampTitle(title: string): string {
  return title.length > MAX_TITLE_CHARS ? title.slice(0, MAX_TITLE_CHARS) : title;
}

const isPage = (v: unknown): v is IndexedPage => {
  const o = v as Partial<IndexedPage> | null;
  return !!o && typeof o.url === "string" && typeof o.title === "string" && typeof o.text === "string" && typeof o.indexedAt === "number";
};

export class PageIndexStore {
  private pages: IndexedPage[];
  private readonly file: string;

  constructor(dataDir: string) {
    this.file = path.join(dataDir, "page_index.json");
    const raw = readJson<unknown>(this.file);
    this.pages = Array.isArray(raw) ? raw.filter(isPage) : [];
  }

  get size(): number {
    return this.pages.length;
  }

  /** Records one page, replacing any earlier capture of the same address. */
  record(url: string, title: string, text: string): void {
    const kept = Array.from(text).slice(0, MAX_TEXT_CHARS).join("");
    if (kept.trim() === "") return;
    this.pages = this.pages.filter((p) => p.url !== url);
    this.pages.push({ url, title: clampTitle(title), text: kept, indexedAt: Date.now() });
    if (this.pages.length > MAX_PAGES) this.pages.splice(0, this.pages.length - MAX_PAGES);
    // Written in bursts: this fires on every page load and the file is megabytes.
    writeJsonDeferred(this.file, this.pages);
  }

  /** Most recently indexed first. */
  search(query: string, limit: number): PageTextHit[] {
    const needle = query.trim();
    if (needle === "") return [];
    const hits: PageTextHit[] = [];
    for (let i = this.pages.length - 1; i >= 0 && hits.length < limit; i--) {
      const page = this.pages[i];
      const m = findCaseInsensitive(page.text, needle);
      if (m) hits.push({ url: page.url, title: page.title, snippet: snippetAround(page.text, m.start, m.length), indexedAt: page.indexedAt });
    }
    return hits;
  }

  /** Emptied whenever history is cleared: a cleared history that kept every page's text would be a lie. */
  clear(): void {
    this.pages = [];
    this.saveNow();
  }

  /** Drops every capture made at or after `sinceMs`. */
  clearSince(sinceMs: number): void {
    const before = this.pages.length;
    this.pages = this.pages.filter((p) => p.indexedAt < sinceMs);
    if (this.pages.length !== before) this.saveNow();
  }

  removeUrl(url: string): void {
    const before = this.pages.length;
    this.pages = this.pages.filter((p) => p.url !== url);
    if (this.pages.length !== before) this.saveNow();
  }

  /** Keeps only the captures of pages in `urls`: what is left of history after a partial sweep. */
  retainUrls(urls: ReadonlySet<string>): void {
    const before = this.pages.length;
    this.pages = this.pages.filter((p) => urls.has(p.url));
    if (this.pages.length !== before) this.saveNow();
  }

  /** Removals go to disk at once, and a queued write must not bring the removed text back. */
  private saveNow(): void {
    cancelDeferred(this.file);
    writeAtomic(this.file, JSON.stringify(this.pages));
  }
}
