import fs from "node:fs";
import path from "node:path";
import { readJson, writeAtomic } from "../storage/atomicFile";
import { isSafeRelativeFile, isValidId, parseManifest, validateManifest, type PluginManifest, type PluginPermission } from "./manifest";

const MAX_STORAGE_BYTES = 5 * 1024 * 1024;

export interface InstalledPlugin {
  manifest: PluginManifest;
  enabled: boolean;
  grantedPermissions: PluginPermission[];
}

interface Registry {
  installed: InstalledPlugin[];
}

export function readRow(row: unknown): InstalledPlugin | null {
  if (typeof row !== "object" || row === null) return null;
  const r = row as Partial<InstalledPlugin>;
  let manifest: PluginManifest;
  try {
    manifest = parseManifest(JSON.stringify(r.manifest ?? null));
  } catch {
    return null;
  }
  if (!isValidId(manifest.id)) return null;
  const granted = Array.isArray(r.grantedPermissions) ? r.grantedPermissions.filter((p) => manifest.permissions.includes(p)) : [];
  return { manifest, enabled: r.enabled === true, grantedPermissions: granted };
}

export class PluginsStore {
  private installed: InstalledPlugin[];
  private readonly unreadable: unknown[] = [];
  readonly pluginsDir: string;
  private readonly registryFile: string;

  constructor(profileDir: string) {
    this.pluginsDir = path.join(profileDir, "plugins");
    this.registryFile = path.join(this.pluginsDir, "registry.json");
    const stored = readJson<Registry>(this.registryFile);
    this.installed = [];
    for (const row of Array.isArray(stored?.installed) ? (stored.installed as unknown[]) : []) {
      const plugin = readRow(row);
      if (plugin) this.installed.push(plugin);
      else this.unreadable.push(row);
    }
  }

  private dropUnreadable(id: string): void {
    for (let i = this.unreadable.length - 1; i >= 0; i--) {
      const m = (this.unreadable[i] as { manifest?: { id?: unknown } } | null)?.manifest;
      if (m?.id === id) this.unreadable.splice(i, 1);
    }
  }

  private save(): void {
    writeAtomic(this.registryFile, JSON.stringify({ installed: [...this.installed, ...this.unreadable] }, null, 2));
  }

  pluginDir(id: string): string | null {
    return isValidId(id) ? path.join(this.pluginsDir, id) : null;
  }

  resolveFile(id: string, file: string): string | null {
    const dir = this.pluginDir(id);
    return dir && isSafeRelativeFile(file) ? path.join(dir, file) : null;
  }

  list(): InstalledPlugin[] {
    return this.installed.map((p) => structuredClone(p));
  }

  get(id: string): InstalledPlugin | undefined {
    const p = this.installed.find((x) => x.manifest.id === id);
    return p && structuredClone(p);
  }

  enabledPlugins(): InstalledPlugin[] {
    return this.installed.filter((p) => p.enabled).map((p) => structuredClone(p));
  }

  install(manifest: PluginManifest, sourceDir: string): InstalledPlugin {
    validateManifest(manifest);
    const dest = this.pluginDir(manifest.id);
    if (!dest) throw new Error("plugin id is not usable as a directory name");
    const staging = path.join(this.pluginsDir, `.staging-${manifest.id}`);
    fs.rmSync(staging, { recursive: true, force: true });
    fs.mkdirSync(staging, { recursive: true });
    try {
      for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
        if (!entry.isFile() || entry.name === "storage.json") continue;
        fs.copyFileSync(path.join(sourceDir, entry.name), path.join(staging, entry.name));
      }
      const oldStorage = path.join(dest, "storage.json");
      if (fs.existsSync(oldStorage)) fs.copyFileSync(oldStorage, path.join(staging, "storage.json"));
      const aside = `${dest}.old`;
      fs.rmSync(aside, { recursive: true, force: true });
      const hadOld = fs.existsSync(dest);
      if (hadOld) fs.renameSync(dest, aside);
      try {
        fs.renameSync(staging, dest);
      } catch (e) {
        if (hadOld) fs.renameSync(aside, dest);
        throw e;
      }
      fs.rmSync(aside, { recursive: true, force: true });
    } catch (e) {
      fs.rmSync(staging, { recursive: true, force: true });
      throw new Error(`couldn't install: ${(e as Error).message}`);
    }
    const plugin: InstalledPlugin = { manifest, enabled: false, grantedPermissions: [] };
    this.installed = this.installed.filter((p) => p.manifest.id !== manifest.id);
    this.dropUnreadable(manifest.id);
    this.installed.push(plugin);
    this.save();
    return structuredClone(plugin);
  }

  setEnabled(id: string, enabled: boolean): InstalledPlugin | undefined {
    const plugin = this.installed.find((p) => p.manifest.id === id);
    if (!plugin) return undefined;
    plugin.enabled = enabled;
    plugin.grantedPermissions = enabled ? [...plugin.manifest.permissions] : [];
    this.save();
    return structuredClone(plugin);
  }

  uninstall(id: string): void {
    this.installed = this.installed.filter((p) => p.manifest.id !== id);
    this.dropUnreadable(id);
    this.save();
    const dir = this.pluginDir(id);
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }

  hasPermission(id: string, permission: PluginPermission): boolean {
    if (permission === "network") return false;
    const p = this.installed.find((x) => x.manifest.id === id);
    return !!p && p.enabled && p.grantedPermissions.includes(permission);
  }

  private storageFile(id: string): string | null {
    const dir = this.pluginDir(id);
    return dir && path.join(dir, "storage.json");
  }

  private readStorage(id: string): Record<string, unknown> {
    const file = this.storageFile(id);
    const stored = file ? readJson<Record<string, unknown>>(file) : undefined;
    return Object.assign(Object.create(null) as Record<string, unknown>, stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {});
  }

  storageGet(id: string, key: string): unknown {
    const value = this.readStorage(id)[key];
    return value === undefined ? null : value;
  }

  storageSet(id: string, key: string, value: unknown): void {
    const file = this.storageFile(id);
    if (!file) throw new Error("plugin id is not usable as a directory name");
    const map = this.readStorage(id);
    map[key] = value === undefined ? null : value;
    const text = JSON.stringify(map);
    if (Buffer.byteLength(text) > MAX_STORAGE_BYTES) {
      throw new Error(`this extension's storage is full (${MAX_STORAGE_BYTES / (1024 * 1024)} MB at most)`);
    }
    writeAtomic(file, text);
  }
}
