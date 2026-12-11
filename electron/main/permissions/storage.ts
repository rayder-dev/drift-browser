import path from "node:path";
import { readJson, writeAtomic } from "../storage/atomicFile";

export type PermissionKind = "camera" | "microphone" | "geolocation" | "notifications" | "cookies" | "autoplay" | "webgpu";
export type PermissionValue = "allow" | "deny" | "ask";

export const PERMISSION_KINDS: readonly PermissionKind[] = ["camera", "microphone", "geolocation", "notifications", "cookies", "autoplay", "webgpu"];
const VALUES: readonly PermissionValue[] = ["allow", "deny", "ask"];

export const isKind = (v: unknown): v is PermissionKind => PERMISSION_KINDS.includes(v as PermissionKind);
export const isValue = (v: unknown): v is PermissionValue => VALUES.includes(v as PermissionValue);

type Entries = Record<string, Partial<Record<PermissionKind, PermissionValue>>>;

export class PermissionsStore {
  private entries: Entries = {};
  private readonly file: string;

  constructor(dataDir: string) {
    this.file = path.join(dataDir, "permissions.json");
    const raw = readJson<Record<string, unknown>>(this.file);
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      for (const [origin, kinds] of Object.entries(raw)) {
        if (typeof kinds !== "object" || kinds === null) continue;
        const clean: Entries[string] = {};
        for (const [k, v] of Object.entries(kinds)) if (isKind(k) && isValue(v)) clean[k] = v;
        if (Object.keys(clean).length > 0) this.entries[origin] = clean;
      }
    }
  }

  get(origin: string, kind: PermissionKind): PermissionValue {
    return this.entries[origin]?.[kind] ?? "ask";
  }

  set(origin: string, kind: PermissionKind, value: PermissionValue): void {
    (this.entries[origin] ??= {})[kind] = value;
    this.save();
  }

  originsWith(kind: PermissionKind, value: PermissionValue): string[] {
    return Object.entries(this.entries)
      .filter(([, kinds]) => kinds[kind] === value)
      .map(([origin]) => origin);
  }

  private readonly listeners: (() => void)[] = [];

  onChange(fn: () => void): void {
    this.listeners.push(fn);
  }

  listForOrigin(origin: string): Partial<Record<PermissionKind, PermissionValue>> {
    return { ...(this.entries[origin] ?? {}) };
  }

  listAll(): [string, Partial<Record<PermissionKind, PermissionValue>>][] {
    return Object.entries(this.entries)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([origin, kinds]) => [origin, { ...kinds }]);
  }

  remove(origin: string, kind: PermissionKind): void {
    const kinds = this.entries[origin];
    if (kinds) {
      delete kinds[kind];
      if (Object.keys(kinds).length === 0) delete this.entries[origin];
    }
    this.save();
  }

  removeOrigin(origin: string): void {
    delete this.entries[origin];
    this.save();
  }

  private save(): void {
    writeAtomic(this.file, JSON.stringify(this.entries, null, 2));
    for (const fn of this.listeners) {
      try {
        fn();
      } catch (e) {
        console.error("a permissions listener failed:", e);
      }
    }
  }
}
