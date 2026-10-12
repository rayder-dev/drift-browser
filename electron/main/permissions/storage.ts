import path from "node:path";
import { readJson, writeAtomic } from "../storage/atomicFile";

// Port of src-tauri/src/permissions/storage.rs. Same file (permissions.json), same shape:
// { "<origin>": { "<kind>": "allow" | "deny" | "ask" } }.

export type PermissionKind = "camera" | "microphone" | "geolocation" | "notifications" | "cookies" | "autoplay";
export type PermissionValue = "allow" | "deny" | "ask";

export const PERMISSION_KINDS: readonly PermissionKind[] = ["camera", "microphone", "geolocation", "notifications", "cookies", "autoplay"];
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

  /** What was decided for a site; "ask" when nothing was. */
  get(origin: string, kind: PermissionKind): PermissionValue {
    return this.entries[origin]?.[kind] ?? "ask";
  }

  set(origin: string, kind: PermissionKind, value: PermissionValue): void {
    (this.entries[origin] ??= {})[kind] = value;
    this.save();
  }

  listForOrigin(origin: string): Partial<Record<PermissionKind, PermissionValue>> {
    return { ...(this.entries[origin] ?? {}) };
  }

  /** Every site with a decision, in address order. */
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
  }
}
