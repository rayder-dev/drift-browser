import path from "node:path";
import { hostMatchesList, isWebContent } from "../lib/urlPolicy";
import { cancelDeferred, readJson, writeAtomic, writeJsonDeferred } from "../storage/atomicFile";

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
    const stored = Array.isArray(raw) ? raw.filter(isMendable).map(mend) : [];
    this.entries = stored.filter((e) => isWebContent(e.url));
    if (this.entries.length !== stored.length) this.saveNow();
  }

  record(url: string, title: string): void {
    if (!isWebContent(url)) return;
    let visitedAt = Date.now();
    for (let i = this.entries.length - 1; i >= 0 && i >= this.entries.length - 20 && this.entries[i].visitedAt >= visitedAt; i--) {
      if (this.entries[i].url === url && this.entries[i].visitedAt === visitedAt) visitedAt++;
    }
    this.entries.push({ url, title: clampTitle(title), visitedAt });
    this.save();
  }

  all(): HistoryEntry[] {
    return this.entries.map((e) => ({ ...e }));
  }

  replaceAll(merged: HistoryEntry[]): void {
    this.entries = merged.map((e) => ({ ...e })).sort((a, b) => a.visitedAt - b.visitedAt);
    this.save();
  }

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

  hasUrl(url: string): boolean {
    return this.entries.some((e) => e.url === url);
  }

  removeVisit(url: string, visitedAt: number): boolean {
    const at = this.entries.findIndex((e) => e.url === url && e.visitedAt === visitedAt);
    if (at < 0) return false;
    this.entries.splice(at, 1);
    this.saveNow();
    return true;
  }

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

  updateLastTitle(url: string, title: string): void {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      if (this.entries[i].url === url) {
        this.entries[i].title = clampTitle(title);
        break;
      }
    }
    this.save();
  }

  import(newEntries: HistoryEntry[]): number {
    const second = (t: number) => Math.floor(t / 1000);
    const seen = new Set(this.entries.map((e) => `${second(e.visitedAt)}\n${e.url}`));
    const now = Date.now();
    let added = 0;
    for (const entry of newEntries) {
      if (!isWebContent(entry.url) || !Number.isFinite(entry.visitedAt) || entry.visitedAt <= 0 || entry.visitedAt > now + 5 * 60_000) continue;
      const e = entry;
      const key = `${second(e.visitedAt)}\n${e.url}`;
      if (seen.has(key)) continue;
      seen.add(key);
      this.entries.push({ ...e, title: typeof e.title === "string" ? clampTitle(e.title) : "" });
      added++;
    }
    this.entries.sort((a, b) => a.visitedAt - b.visitedAt);
    this.save();
    return added;
  }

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

function isMendable(v: unknown): boolean {
  const e = v as Partial<HistoryEntry> | null;
  return typeof e === "object" && e !== null && typeof e.url === "string" && typeof e.visitedAt === "number";
}

function mend(v: unknown): HistoryEntry {
  const e = v as HistoryEntry;
  return typeof e.title === "string" ? e : { ...e, title: "" };
}
