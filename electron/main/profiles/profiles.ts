import fs from "node:fs";
import path from "node:path";
import { readJson, writeAtomic } from "../storage/atomicFile";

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
    let list = Array.isArray(stored?.profiles) ? stored.profiles.filter(isProfile) : [];
    if (list.length === 0) list = this.profilesFromFolders();
    if (list.length > 0) {
      this.profiles = list;
      this.active = list.some((p) => p.id === stored?.activeId) ? (stored?.activeId as string) : list[0].id;
    } else {
      this.profiles = [{ id: "default", name: "Person 1", color: DEFAULT_COLORS[0] }];
      this.active = "default";
    }
    this.save();
  }

  private profilesFromFolders(): Profile[] {
    let names: string[];
    try {
      names = fs.readdirSync(path.join(this.root, "profiles"), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    } catch {
      return [];
    }
    const ids = names.filter((id) => isPlainProfileId(id) && !fs.existsSync(path.join(this.root, "profiles", id, REMOVED_MARKER))).sort();
    ids.sort((a, b) => Number(b === "default") - Number(a === "default"));
    return ids.map((id, n) => ({ id, name: `Person ${n + 1}`, color: DEFAULT_COLORS[n % DEFAULT_COLORS.length] }));
  }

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

  remove(id: string): boolean {
    if (this.profiles.length <= 1 || !this.has(id)) return false;
    const wasActive = this.active === id;
    this.profiles = this.profiles.filter((p) => p.id !== id);
    if (wasActive) this.active = this.profiles[0].id;
    this.save();
    if (wasActive) this.markRemoved(id);
    else this.discardDir(id);
    return true;
  }

  private markRemoved(id: string): void {
    if (!isPlainProfileId(id)) return;
    try {
      fs.mkdirSync(this.dirOf(id), { recursive: true });
      fs.writeFileSync(path.join(this.dirOf(id), REMOVED_MARKER), "");
    } catch {
      void 0;
    }
  }

  setActive(id: string): void {
    if (!this.has(id)) return;
    this.active = id;
    this.save();
  }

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
        void 0;
      }
    }
  }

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
        void 0;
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
