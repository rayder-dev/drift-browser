import { app } from "electron";
import path from "node:path";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { noArgs, record, str } from "../ipc/validate";
import { readJson, writeAtomic } from "../storage/atomicFile";

const MAX_GROUPS = 500;
const MAX_TAB_IDS_PER_GROUP = 2000;
const UI = ["chrome", "overlay", "internal"] as const;

export interface TabGroup {
  id: string;
  name: string;
  color: string;
  collapsed: boolean;
  tabIds: string[];
}

function groupsOf(raw: unknown): TabGroup[] {
  if (!Array.isArray(raw)) throw new Error("expected a list of groups");
  return raw.slice(0, MAX_GROUPS).map((g) => {
    const r = record(g);
    if (typeof r.collapsed !== "boolean") throw new Error("expected collapsed flag");
    const tabIds = Array.isArray(r.tabIds) ? r.tabIds.slice(0, MAX_TAB_IDS_PER_GROUP).map((t) => str(t, 64)) : [];
    return { id: str(r.id, 64), name: str(r.name, 200), color: str(r.color, 64), collapsed: r.collapsed, tabIds };
  });
}

export function mergeWindowGroups(windows: ReadonlyMap<string, TabGroup[]>): TabGroup[] {
  return [...windows.keys()].sort().flatMap((label) => windows.get(label) ?? []).slice(0, MAX_GROUPS);
}

export function registerTabGroupCommands(engine: BrowserEngine, profileDir: string): void {
  const file = path.join(profileDir, "tab_groups.json");
  const stored = readJson<unknown>(file);
  let saved: TabGroup[] = [];
  try {
    saved = Array.isArray(stored) ? groupsOf(stored) : [];
  } catch {
    saved = [];
  }
  const windows = new Map<string, TabGroup[]>();
  const watching = new Set<string>();
  let quitting = false;
  app.on("before-quit", () => {
    quitting = true;
  });
  const persist = () => {
    saved = mergeWindowGroups(windows);
    writeAtomic(file, JSON.stringify(saved));
  };

  engine.commands.register("list_tab_groups", { allow: UI, validate: noArgs, handler: () => saved });

  engine.commands.register("save_tab_groups", {
    allow: ["chrome"],
    validate: (raw) => ({ groups: groupsOf(record(raw).groups) }),
    handler: (a, ctx) => {
      const label = engine.labelOf(ctx.sender);
      const win = engine.windows.byLabel(label);
      if (!win) return;
      if (win.incognito) return;
      windows.set(label, a.groups);
      if (!watching.has(label)) {
        watching.add(label);
        win.base.once("closed", () => {
          watching.delete(label);
          if (quitting) return;
          if (windows.delete(label)) persist();
        });
      }
      persist();
    },
  });
}
