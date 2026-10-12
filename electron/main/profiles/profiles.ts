import fs from "node:fs";
import path from "node:path";
import { readJson, writeAtomic } from "../storage/atomicFile";

// Port of src-tauri/src/profiles/storage.rs. profiles.json sits in the root data folder;
// each profile's own data (settings, bookmarks, the browser's cookies) lives in profiles/<id>/.

export interface Profile {
  id: string;
  name: string;
  color: string;
}

interface Stored {
  profiles: Profile[];
  activeId: string;
}

const DEFAULT_COLORS = ["#5b8cff", "#8b5cf6", "#22c55e", "#f59e0b", "#ef4b4b"];
const REMOVED_MARKER = ".removed";

/** A profile id is one plain folder name; anything with a separator or `..` touches nothing. */
export function isPlainProfileId(id: string): boolean {
  return /^[A-Za-z0-9_-]+$/.test(id);
}

export class ProfilesStore {
  private profiles: Profile[];
  private active: string;
  private readonly file: string;

  constructor(private readonly root: string) {
    this.file = path.join(root, "profiles.json");
    const stored = readJson<Partial<Stored>>(this.file);
    const list = Array.isArray(stored?.profiles) ? stored.profiles.filter(isProfile) : [];
    if (list.length > 0) {
      this.profiles = list;
      this.active = list.some((p) => p.id === stored?.activeId) ? (stored?.activeId as string) : list[0].id;
    } else {
      this.profiles = [{ id: "default", name: "Person 1", color: DEFAULT_COLORS[0] }];
      this.active = "default";
    }
    this.save();
  }

  /** Folder holding the data of profile `id`. */
  dirOf(id: string): string {
    return path.join(this.root, "profiles", id);
  }

  list(): Profile[] {
    return this.profiles.map((p) => ({ ...p }));
  }

  activeId(): string {
    return this.active;
  }

  has(id: string): boolean {
    return this.profiles.some((p) => p.id === id);
  }

  create(name: string, color?: string): Profile {
    const base = `p-${Date.now()}`;
    let id = base;
    for (let n = 1; this.has(id); n++) id = `${base}-${n}`;
    const profile = { id, name, color: color ?? DEFAULT_COLORS[this.profiles.length % DEFAULT_COLORS.length] };
    this.profiles.push(profile);
    this.save();
    return { ...profile };
  }

  rename(id: string, name: string): void {
    const p = this.profiles.find((x) => x.id === id);
    if (p) p.name = name;
    this.save();
  }

  /** Removes a profile and returns true if it was removed. The last profile is never removed. */
  remove(id: string): boolean {
    if (this.profiles.length <= 1 || !this.has(id)) return false;
    this.profiles = this.profiles.filter((p) => p.id !== id);
    if (this.active === id) this.active = this.profiles[0].id;
    this.save();
    this.discardDir(id);
    return true;
  }

  setActive(id: string): void {
    if (!this.has(id)) return;
    this.active = id;
    this.save();
  }

  /** Deletes a removed profile's folder; if something holds it open, marks it for the next launch. */
  private discardDir(id: string): void {
    if (!isPlainProfileId(id)) return;
    const dir = this.dirOf(id);
    if (!fs.existsSync(dir)) return;
    try {
      fs.writeFileSync(path.join(dir, REMOVED_MARKER), "");
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      try {
        fs.writeFileSync(path.join(dir, REMOVED_MARKER), "");
      } catch {
        /* the sweep at next launch tries again */
      }
    }
  }

  /** Deletes every folder marked as removed, except the active profile's. */
  sweepRemoved(): void {
    const dir = path.join(this.root, "profiles");
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (name === this.active || !isPlainProfileId(name)) continue;
      const folder = path.join(dir, name);
      if (!fs.existsSync(path.join(folder, REMOVED_MARKER))) continue;
      try {
        fs.rmSync(folder, { recursive: true, force: true });
      } catch {
        /* still in use; next launch */
      }
    }
  }

  private save(): void {
    writeAtomic(this.file, JSON.stringify({ profiles: this.profiles, activeId: this.active }, null, 2));
  }
}

function isProfile(v: unknown): v is Profile {
  const p = v as Profile;
  return typeof p === "object" && p !== null && typeof p.id === "string" && isPlainProfileId(p.id) && typeof p.name === "string" && typeof p.color === "string";
}
