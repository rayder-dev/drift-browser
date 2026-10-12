import path from "node:path";
import { readJson, writeAtomic } from "../storage/atomicFile";

// Port of src-tauri/src/newtab/storage.rs: the shortcut grid on the New Tab page. Same file
// (newtab_shortcuts.json) and shape.

export interface PinnedShortcut {
  url: string;
  label: string;
}

interface Data {
  pinned: PinnedShortcut[];
  hidden: string[];
}

export const MAX_HIDDEN = 200;

export class NewTabShortcutsStore {
  private data: Data;
  private readonly file: string;

  constructor(dataDir: string) {
    this.file = path.join(dataDir, "newtab_shortcuts.json");
    const raw = readJson<Partial<Data>>(this.file);
    this.data = {
      pinned: Array.isArray(raw?.pinned) ? raw.pinned.filter((p) => typeof p?.url === "string" && typeof p?.label === "string") : [],
      hidden: Array.isArray(raw?.hidden) ? raw.hidden.filter((u): u is string => typeof u === "string") : [],
    };
  }

  /** Adds a shortcut, or relabels it if it is already there. Pinning something undoes its removal. */
  pin(url: string, label: string): void {
    this.data.hidden = this.data.hidden.filter((u) => u !== url);
    const existing = this.data.pinned.find((p) => p.url === url);
    if (existing) existing.label = label;
    else this.data.pinned.push({ url, label });
    this.save();
  }

  /** Takes a shortcut off the grid, pinned or not: the address is remembered so history does not bring it back. */
  remove(url: string): void {
    this.data.pinned = this.data.pinned.filter((p) => p.url !== url);
    if (!this.data.hidden.includes(url)) this.data.hidden.push(url);
    if (this.data.hidden.length > MAX_HIDDEN) this.data.hidden.splice(0, this.data.hidden.length - MAX_HIDDEN);
    this.save();
  }

  pinned(): PinnedShortcut[] {
    return this.data.pinned.map((p) => ({ ...p }));
  }

  hidden(): Set<string> {
    return new Set(this.data.hidden);
  }

  private save(): void {
    writeAtomic(this.file, JSON.stringify(this.data, null, 2));
  }
}
