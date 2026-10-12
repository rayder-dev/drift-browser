import path from "node:path";
import { readJson, writeAtomic } from "../storage/atomicFile";

// Port of src-tauri/src/bookmarks/folders.rs. Same file (bookmark_folders.json) and same shape.

export interface Folder {
  id: string;
  name: string;
  createdAt: number;
  hidden: boolean;
  updatedAt?: number;
}

let nextSuffix = 0;
const nextId = () => `f${Date.now()}-${nextSuffix++}`;

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export class FoldersStore {
  private items: Folder[];
  private readonly file: string;

  constructor(dataDir: string) {
    this.file = path.join(dataDir, "bookmark_folders.json");
    const raw = readJson<unknown>(this.file);
    this.items = Array.isArray(raw) ? raw.filter(isFolder).map((f) => ({ ...f, hidden: f.hidden === true })) : [];
  }

  list(): Folder[] {
    return this.items.map((f) => ({ ...f }));
  }

  replaceAll(merged: Folder[]): void {
    this.items = merged.map((f) => ({ ...f }));
    this.save();
  }

  /** Creates a folder; one of the same name (ignoring case) in the same kind (private or not) is reused. */
  create(name: string, hidden: boolean): Folder {
    const n = name.trim();
    if (n === "") throw new Error("A folder needs a name.");
    const existing = this.items.find((f) => f.hidden === hidden && sameName(f.name, n));
    if (existing) return { ...existing };
    const now = Date.now();
    const folder: Folder = { id: nextId(), name: n, createdAt: now, hidden, updatedAt: now };
    this.items.push(folder);
    this.save();
    return { ...folder };
  }

  rename(id: string, name: string): void {
    const n = name.trim();
    if (n === "") throw new Error("A folder needs a name.");
    const folder = this.items.find((f) => f.id === id);
    if (!folder) throw new Error("That folder no longer exists.");
    if (this.items.some((f) => f.id !== id && f.hidden === folder.hidden && sameName(f.name, n))) {
      throw new Error(`There is already a folder called “${n}”.`);
    }
    folder.name = n;
    folder.updatedAt = Date.now();
    this.save();
  }

  setHidden(id: string, hidden: boolean): void {
    const folder = this.items.find((f) => f.id === id);
    if (!folder) throw new Error("That folder no longer exists.");
    if (this.items.some((f) => f.id !== id && f.hidden === hidden && sameName(f.name, folder.name))) {
      throw new Error(`There is already a${hidden ? " private" : "n ordinary"} folder called “${folder.name}”.`);
    }
    folder.hidden = hidden;
    folder.updatedAt = Date.now();
    this.save();
  }

  isHidden(id: string): boolean {
    return this.items.some((f) => f.id === id && f.hidden);
  }

  hiddenIds(): string[] {
    return this.items.filter((f) => f.hidden).map((f) => f.id);
  }

  remove(id: string): void {
    const before = this.items.length;
    this.items = this.items.filter((f) => f.id !== id);
    if (this.items.length !== before) this.save();
  }

  private save(): void {
    writeAtomic(this.file, JSON.stringify(this.items, null, 2));
  }
}

function isFolder(v: unknown): v is Folder {
  const f = v as Folder;
  return typeof f === "object" && f !== null && typeof f.id === "string" && typeof f.name === "string" && typeof f.createdAt === "number";
}
