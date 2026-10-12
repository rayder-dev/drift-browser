import path from "node:path";
import { hostMatchesList, isWebContent } from "../lib/urlPolicy";
import { cancelDeferred, readJson, writeAtomic, writeJsonDeferred } from "../storage/atomicFile";

// Port of src-tauri/src/history/storage.rs. Same file (history.json), same shape:
// one row per visit, oldest first, no length limit.

export interface HistoryEntry {
  url: string;
  title: string;
  visitedAt: number;
}

export interface TopSite {
  url: string;
  label: string;
  visitCount: number;
}

/** A burst of visits is written once after this long. */
const WRITE_DELAY_MS = 1500;
const MAX_TITLE_LEN = 512;

function clampTitle(title: string): string {
  return title.length > MAX_TITLE_LEN ? title.slice(0, MAX_TITLE_LEN) : title;
}

export class HistoryStore {
  private entries: HistoryEntry[];
  private readonly file: string;

  constructor(dataDir: string) {
    this.file = path.join(dataDir, "history.json");
    const raw = readJson<unknown>(this.file);
    const stored = Array.isArray(raw) ? raw.filter(isEntry) : [];
    // Internal pages never belong in history; drop any that an old build let in.
    this.entries = stored.filter((e) => isWebContent(e.url));
    if (this.entries.length !== stored.length) this.saveNow();
  }

  /** A visit to a web page; internal pages are ignored. */
  record(url: string, title: string): void {
    if (!isWebContent(url)) return;
    this.entries.push({ url, title: clampTitle(title), visitedAt: Date.now() });
    this.save();
  }

  /** Every visit, oldest first (a copy). */
  all(): HistoryEntry[] {
    return this.entries.map((e) => ({ ...e }));
  }

  replaceAll(merged: HistoryEntry[]): void {
    this.entries = merged.map((e) => ({ ...e })).sort((a, b) => a.visitedAt - b.visitedAt);
    this.save();
  }

  /** Removals are written at once: someone who deleted history expects it gone from disk. */
  clear(): void {
    this.entries = [];
    this.saveNow();
  }

  removeUrl(url: string): number {
    const before = this.entries.length;
    this.entries = this.entries.filter((e) => e.url !== url);
    const removed = before - this.entries.length;
    if (removed > 0) this.saveNow();
    return removed;
  }

  removeVisit(url: string, visitedAt: number): boolean {
    const at = this.entries.findIndex((e) => e.url === url && e.visitedAt === visitedAt);
    if (at < 0) return false;
    this.entries.splice(at, 1);
    this.saveNow();
    return true;
  }

  /** Forgets everything from `sinceMs` on. */
  clearSince(sinceMs: number): void {
    this.entries = this.entries.filter((e) => e.visitedAt < sinceMs);
    this.saveNow();
  }

  removeOlderThan(cutoffMs: number): number {
    const before = this.entries.length;
    this.entries = this.entries.filter((e) => e.visitedAt >= cutoffMs);
    const removed = before - this.entries.length;
    if (removed > 0) this.saveNow();
    return removed;
  }

  /** Clears history except for the sites the person asked to keep. */
  clearExceptHosts(keepHosts: string[]): void {
    this.entries = this.entries.filter((e) => {
      try {
        return hostMatchesList(keepHosts, new URL(e.url).hostname);
      } catch {
        return false;
      }
    });
    this.saveNow();
  }

  /** The page's real title arrives after the visit was recorded; put it on the latest visit. */
  updateLastTitle(url: string, title: string): void {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      if (this.entries[i].url === url) {
        this.entries[i].title = clampTitle(title);
        break;
      }
    }
    this.save();
  }

  /** Merges visits from elsewhere, skipping any (url, time) already present; returns how many were added. */
  import(newEntries: HistoryEntry[]): number {
    const seen = new Set(this.entries.map((e) => `${e.visitedAt}\n${e.url}`));
    let added = 0;
    for (const e of newEntries) {
      const key = `${e.visitedAt}\n${e.url}`;
      if (seen.has(key)) continue;
      seen.add(key);
      this.entries.push({ ...e });
      added++;
    }
    this.entries.sort((a, b) => a.visitedAt - b.visitedAt);
    this.save();
    return added;
  }

  /** Newest first, optionally filtered by URL or title (case-insensitive), paged by offset and limit. */
  recentPage(query: string | undefined, offset: number, limit: number): HistoryEntry[] {
    const needle = (query ?? "").toLowerCase();
    const out: HistoryEntry[] = [];
    let skipped = 0;
    for (let i = this.entries.length - 1; i >= 0 && out.length < limit; i--) {
      const e = this.entries[i];
      if (needle !== "" && !e.url.toLowerCase().includes(needle) && !e.title.toLowerCase().includes(needle)) continue;
      if (skipped < offset) {
        skipped++;
        continue;
      }
      out.push({ ...e });
    }
    return out;
  }

  recent(query: string | undefined, limit: number): HistoryEntry[] {
    return this.recentPage(query, 0, limit);
  }

  /** Most visited pages, ties broken by the latest visit and then by address. */
  topSites(limit: number): TopSite[] {
    const byUrl = new Map<string, { count: number; latestAt: number; title: string }>();
    for (const e of this.entries) {
      try {
        new URL(e.url);
      } catch {
        continue;
      }
      const agg = byUrl.get(e.url) ?? { count: 0, latestAt: -Infinity, title: e.title };
      agg.count++;
      if (e.visitedAt >= agg.latestAt) {
        agg.latestAt = e.visitedAt;
        agg.title = e.title;
      }
      byUrl.set(e.url, agg);
    }
    return [...byUrl.entries()]
      .sort(([ua, a], [ub, b]) => b.count - a.count || b.latestAt - a.latestAt || (ua < ub ? -1 : ua > ub ? 1 : 0))
      .slice(0, limit)
      .map(([url, a]) => ({ url, label: a.title, visitCount: a.count }));
  }

  private save(): void {
    writeJsonDeferred(this.file, this.entries, WRITE_DELAY_MS);
  }

  private saveNow(): void {
    cancelDeferred(this.file);
    writeAtomic(this.file, JSON.stringify(this.entries));
  }
}

function isEntry(v: unknown): v is HistoryEntry {
  const e = v as HistoryEntry;
  return typeof e === "object" && e !== null && typeof e.url === "string" && typeof e.title === "string" && typeof e.visitedAt === "number";
}
