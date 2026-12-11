import path from "node:path";
import { readJson, writeJsonDeferred } from "../storage/atomicFile";

export type DownloadState = "inProgress" | "paused" | "interrupted" | "completed" | "failed" | "cancelled";
export type DownloadSource = "direct" | "hls" | "dash" | "page";

export interface DownloadEntry {
  id: string;
  url: string;
  filename: string;
  path: string;
  state: DownloadState;
  startedAt: number;
  receivedBytes: number;
  totalBytes: number | null;
  supportsRange: boolean | null;
  byEngine: boolean;
  source: DownloadSource;
  error: string | null;
  detail: string | null;
  note: string | null;
  pageUrl: string | null;
  incognito: boolean;
}

export interface ResumeData {
  urlChain: string[];
  mimeType: string;
  offset: number;
  length: number;
  lastModified: string;
  eTag: string;
  startTime: number;
}

const MAX_ENTRIES = 500;

type Stored = Omit<DownloadEntry, "incognito"> & { resume?: ResumeData | null };

export class DownloadsStore {
  private entries: DownloadEntry[];
  private readonly resumeData = new Map<string, ResumeData>();
  private readonly file: string;
  private nextId: number;

  constructor(dataDir: string) {
    this.file = path.join(dataDir, "downloads.json");
    const raw = readJson<unknown>(this.file);
    const stored = Array.isArray(raw) ? raw.filter(isStored) : [];
    let changed = false;
    this.entries = stored.map((s) => {
      const entry = fill(s);
      if (s.resume) this.resumeData.set(entry.id, s.resume);
      if (entry.state === "inProgress") {
        entry.state = entry.byEngine ? "failed" : "interrupted";
        changed = true;
      }
      return entry;
    });
    this.nextId = this.entries.reduce((max, e) => (/^\d+$/.test(e.id) ? Math.max(max, Number(e.id)) : max), 0);
    if (changed) this.save();
  }

  start(url: string, filename: string, filePath: string, incognito: boolean): string {
    const id = String(++this.nextId);
    this.entries.push({
      id, url, filename, path: filePath, state: "inProgress", startedAt: Date.now(), receivedBytes: 0, totalBytes: null,
      supportsRange: null, byEngine: false, source: "direct", error: null, detail: null, note: null, pageUrl: null, incognito,
    });
    for (let i = 0; this.entries.length > MAX_ENTRIES && i < this.entries.length; ) {
      if (isFinished(this.entries[i])) this.resumeData.delete(this.entries.splice(i, 1)[0].id);
      else i++;
    }
    while (this.entries.length > MAX_ENTRIES) this.resumeData.delete(this.entries.shift()!.id);
    this.save();
    return id;
  }

  get(id: string): DownloadEntry | undefined {
    const e = this.entries.find((x) => x.id === id);
    return e ? { ...e } : undefined;
  }

  list(): DownloadEntry[] {
    return this.entries.map((e) => ({ ...e })).reverse();
  }

  private edit(id: string, change: (e: DownloadEntry) => void, persist = true): void {
    const e = this.entries.find((x) => x.id === id);
    if (!e) return;
    change(e);
    if (persist) this.save();
  }

  setState(id: string, state: DownloadState): void {
    this.edit(id, (e) => void (e.state = state));
  }

  updateProgress(id: string, receivedBytes: number, totalBytes: number | null): void {
    this.edit(id, (e) => {
      e.receivedBytes = receivedBytes;
      e.totalBytes = totalBytes;
    }, false);
  }

  setSupportsRange(id: string, supportsRange: boolean): void {
    this.edit(id, (e) => void (e.supportsRange = supportsRange));
  }

  setFailure(id: string, error: string | null, detail: string | null): void {
    this.edit(id, (e) => {
      e.error = error;
      e.detail = detail;
    }, false);
  }

  setSource(id: string, source: DownloadSource, pageUrl: string | null): void {
    this.edit(id, (e) => {
      e.source = source;
      e.pageUrl = pageUrl;
    });
  }

  setNote(id: string, note: string | null): void {
    this.edit(id, (e) => void (e.note = note), false);
  }

  renameTarget(id: string, filePath: string, filename: string): void {
    this.edit(id, (e) => {
      e.path = filePath;
      e.filename = filename;
    });
  }

  finish(id: string, filePath: string, filename: string): void {
    this.edit(id, (e) => {
      e.state = "completed";
      e.path = filePath;
      e.filename = filename;
      e.error = null;
      e.detail = null;
      e.note = null;
    });
    this.resumeData.delete(id);
  }

  setResume(id: string, data: ResumeData | null): void {
    if (data) this.resumeData.set(id, data);
    else this.resumeData.delete(id);
    this.save();
  }

  resumeOf(id: string): ResumeData | undefined {
    return this.resumeData.get(id);
  }

  clear(): DownloadEntry[] {
    const removed = this.entries.filter(isFinished);
    this.entries = this.entries.filter((e) => !isFinished(e));
    for (const e of removed) this.resumeData.delete(e.id);
    this.save();
    return removed;
  }

  clearSince(sinceMs: number): DownloadEntry[] {
    const doomed = (e: DownloadEntry) => e.startedAt >= sinceMs && isFinished(e);
    const removed = this.entries.filter(doomed);
    if (removed.length > 0) {
      this.entries = this.entries.filter((e) => !doomed(e));
      for (const e of removed) this.resumeData.delete(e.id);
      this.save();
    }
    return removed;
  }

  removeWhere(doomed: (e: DownloadEntry) => boolean): DownloadEntry[] {
    const removed = this.entries.filter(doomed);
    if (removed.length === 0) return removed;
    this.entries = this.entries.filter((e) => !doomed(e));
    for (const e of removed) this.resumeData.delete(e.id);
    this.save();
    return removed;
  }

  remove(id: string): DownloadEntry | undefined {
    const at = this.entries.findIndex((e) => e.id === id);
    if (at < 0) return undefined;
    const [removed] = this.entries.splice(at, 1);
    this.resumeData.delete(id);
    this.save();
    return removed;
  }

  private save(): void {
    const persistable: Stored[] = this.entries
      .filter((e) => !e.incognito)
      .map(({ incognito: _incognito, ...rest }) => ({ ...rest, resume: this.resumeData.get(rest.id) ?? null }));
    writeJsonDeferred(this.file, persistable);
  }
}

const isFinished = (e: DownloadEntry): boolean => e.state === "completed" || e.state === "failed" || e.state === "cancelled";

const STATES = new Set<string>(["inProgress", "paused", "interrupted", "completed", "failed", "cancelled"]);
const SOURCES = new Set<string>(["direct", "hls", "dash", "page"]);

function isStored(v: unknown): v is Stored {
  const e = v as Stored;
  return typeof e === "object" && e !== null && typeof e.id === "string" && typeof e.url === "string" && typeof e.filename === "string"
    && typeof e.path === "string" && STATES.has(e.state) && typeof e.startedAt === "number";
}

function fill(s: Stored): DownloadEntry {
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    id: s.id, url: s.url, filename: s.filename, path: s.path, state: s.state, startedAt: s.startedAt,
    receivedBytes: typeof s.receivedBytes === "number" ? s.receivedBytes : 0,
    totalBytes: typeof s.totalBytes === "number" ? s.totalBytes : null,
    supportsRange: typeof s.supportsRange === "boolean" ? s.supportsRange : null,
    byEngine: s.byEngine === true,
    source: SOURCES.has(s.source) ? s.source : "direct",
    error: str(s.error), detail: str(s.detail), note: str(s.note), pageUrl: str(s.pageUrl),
    incognito: false,
  };
}
