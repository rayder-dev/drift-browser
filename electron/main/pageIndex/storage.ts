import path from "node:path";
import { cancelDeferred, readJson, writeAtomic, writeJsonDeferred } from "../storage/atomicFile";

export const MAX_TEXT_CHARS = 8000;
export const MAX_PAGES = 1500;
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
  snippet: string;
  indexedAt: number;
}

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

export function findCaseInsensitive(haystack: string, needle: string): { start: number; length: number } | null {
  const nativeLower = needle.toLowerCase();
  if (nativeLower.length === needle.length && nativeLower !== "") {
    const hay = haystack.toLowerCase();
    if (hay.length === haystack.length) {
      const at = hay.indexOf(nativeLower);
      if (at < 0) return null;
      const pairsBefore = (end: number) => {
        let n = 0;
        for (let i = 0; i < end; i++) {
          const c = haystack.charCodeAt(i);
          if (c >= 0xd800 && c <= 0xdbff) n++;
        }
        return n;
      };
      const start = at - pairsBefore(at);
      const length = nativeLower.length - (pairsBefore(at + nativeLower.length) - pairsBefore(at));
      return { start, length };
    }
  }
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

  record(url: string, title: string, text: string): void {
    const kept = Array.from(text.slice(0, MAX_TEXT_CHARS * 2)).slice(0, MAX_TEXT_CHARS).join("");
    if (kept.trim() === "") return;
    this.pages = this.pages.filter((p) => p.url !== url);
    this.pages.push({ url, title: clampTitle(title), text: kept, indexedAt: Date.now() });
    if (this.pages.length > MAX_PAGES) this.pages.splice(0, this.pages.length - MAX_PAGES);
    writeJsonDeferred(this.file, this.pages);
  }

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

  clear(): void {
    this.pages = [];
    this.saveNow();
  }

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

  retainUrls(urls: ReadonlySet<string>): void {
    const before = this.pages.length;
    this.pages = this.pages.filter((p) => urls.has(p.url));
    if (this.pages.length !== before) this.saveNow();
  }

  private saveNow(): void {
    cancelDeferred(this.file);
    writeAtomic(this.file, JSON.stringify(this.pages));
  }
}
