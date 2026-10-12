import path from "node:path";
import { readJson, writeAtomic } from "../storage/atomicFile";

// Port of src-tauri/src/reader_mode.rs (the block type and its bounds) and saved_articles/storage.rs.
// saved_articles.json: the reading panel's text-only extractions, kept with a note of the person's own.

export type ReadingBlock =
  | { type: "heading"; level: number; text: string }
  | { type: "paragraph"; text: string }
  | { type: "listItem"; text: string }
  | { type: "quote"; text: string }
  | { type: "image"; src: string; alt: string };

/**
 * Most blocks kept from one extraction, and the most text across all of them. An article is hundreds of
 * blocks and tens of thousands of characters; these are an order of magnitude above that. A page can
 * call the bridge directly with a payload of any size, which would otherwise reach the panel and,
 * if saved, the disk.
 */
const MAX_BLOCKS = 2000;
const MAX_TOTAL_CHARS = 400_000;
/** A title and a site name are one line each in the panel's header. */
const MAX_HEADING_CHARS = 300;

const cut = (text: string, max: number) => Array.from(text).slice(0, max).join("");

/** Turns whatever a page reported into well-formed blocks inside the bounds; anything else is dropped. */
export function clampBlocks(raw: unknown): ReadingBlock[] {
  if (!Array.isArray(raw)) return [];
  let budget = MAX_TOTAL_CHARS;
  const take = (v: unknown): string => {
    const kept = cut(typeof v === "string" ? v : "", budget);
    budget -= Array.from(kept).length;
    return kept;
  };
  const out: ReadingBlock[] = [];
  for (const b of raw.slice(0, MAX_BLOCKS)) {
    if (budget <= 0) break;
    if (!b || typeof b !== "object") continue;
    const o = b as Record<string, unknown>;
    switch (o.type) {
      case "heading": {
        const level = typeof o.level === "number" && Number.isInteger(o.level) && o.level >= 1 && o.level <= 6 ? o.level : 2;
        out.push({ type: "heading", level, text: take(o.text) });
        break;
      }
      case "paragraph":
      case "listItem":
      case "quote":
        out.push({ type: o.type, text: take(o.text) });
        break;
      case "image":
        out.push({ type: "image", src: cut(typeof o.src === "string" ? o.src : "", MAX_HEADING_CHARS * 10), alt: cut(typeof o.alt === "string" ? o.alt : "", MAX_HEADING_CHARS) });
        break;
    }
  }
  return out;
}

export const clampHeading = (text: unknown): string => cut(typeof text === "string" ? text : "", MAX_HEADING_CHARS);

export interface SavedArticle {
  id: string;
  url: string;
  title: string;
  siteName: string;
  blocks: ReadingBlock[];
  /** The person's own text, separate from the frozen extraction. */
  note: string;
  savedAt: number;
}

const isArticle = (v: unknown): v is SavedArticle => {
  const o = v as Partial<SavedArticle> | null;
  return !!o && typeof o.id === "string" && typeof o.url === "string" && typeof o.title === "string" && Array.isArray(o.blocks) && typeof o.savedAt === "number";
};

export class SavedArticlesStore {
  private entries: SavedArticle[];
  private readonly file: string;

  constructor(dataDir: string) {
    this.file = path.join(dataDir, "saved_articles.json");
    const raw = readJson<unknown>(this.file);
    this.entries = Array.isArray(raw) ? raw.filter(isArticle).map((a) => ({ ...a, siteName: a.siteName ?? "", note: a.note ?? "" })) : [];
  }

  /** Newest first. */
  list(): SavedArticle[] {
    return [...this.entries].sort((a, b) => b.savedAt - a.savedAt);
  }

  isSaved(url: string): boolean {
    return this.entries.some((e) => e.url === url);
  }

  /** Saving an address again refreshes the snapshot and keeps the id and the note. */
  add(url: string, title: string, siteName: string, blocks: ReadingBlock[]): SavedArticle {
    const existing = this.entries.find((e) => e.url === url);
    if (existing) {
      Object.assign(existing, { title, siteName, blocks, savedAt: Date.now() });
      this.save();
      return existing;
    }
    const entry: SavedArticle = { id: `${Date.now()}-${this.entries.length}`, url, title, siteName, blocks, note: "", savedAt: Date.now() };
    this.entries.push(entry);
    this.save();
    return entry;
  }

  remove(id: string): void {
    this.entries = this.entries.filter((e) => e.id !== id);
    this.save();
  }

  updateNote(id: string, note: string): SavedArticle | null {
    const entry = this.entries.find((e) => e.id === id);
    if (!entry) return null;
    entry.note = note;
    this.save();
    return entry;
  }

  private save(): void {
    writeAtomic(this.file, JSON.stringify(this.entries));
  }
}
