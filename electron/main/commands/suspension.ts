import os from "node:os";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { processSampler } from "../engine/ProcessSampler";
import { bool, record, str } from "../ipc/validate";
import type { Settings } from "../settings/settings";
import type { TabFlags } from "./tabFeatures";

const UI = ["chrome", "overlay", "internal"] as const;
const SNAPSHOT_TIMEOUT_MS = 3000;
const SWEEP_INTERVAL_MS = 30_000;
const MEMORY_PRESSURE_RATIO = 0.5;

export function restoreScript(snapshotJson: string): string {
  let literal = "null";
  try {
    literal = JSON.stringify(JSON.parse(snapshotJson));
  } catch {
    void 0;
  }
  return `(function () {
  var snapshot;
  try { snapshot = ${literal}; } catch (e) { return; }
  if (!snapshot) return;
  (snapshot.formValues || []).forEach(function (entry) {
    var key = entry[0], value = entry[1], kind = entry[2], at = entry[3] || 0;
    var el = document.getElementsByName(key)[at] || (at === 0 ? document.getElementById(key) : null);
    if (!el) return;
    if (kind === 'checked') { el.checked = !!value; } else { el.value = value; }
  });
  window.scrollTo(snapshot.scrollX || 0, snapshot.scrollY || 0);
})();`;
}

export function samePage(saved: string, now: string): boolean {
  try {
    const a = new URL(saved);
    const b = new URL(now);
    return a.origin === b.origin && a.pathname === b.pathname;
  } catch {
    return false;
  }
}

export function tabMemoryShares(pidOfTab: Map<string, number | undefined>, memoryOf: Map<number, number>): { total: number; share: Map<string, number> } {
  const users = new Map<number, number>();
  for (const pid of pidOfTab.values()) if (pid) users.set(pid, (users.get(pid) ?? 0) + 1);
  let total = 0;
  for (const pid of users.keys()) total += memoryOf.get(pid) ?? 0;
  const share = new Map<string, number>();
  for (const [id, pid] of pidOfTab) if (pid) share.set(id, (memoryOf.get(pid) ?? 0) / (users.get(pid) ?? 1));
  return { total, share };
}

export interface SleepFacts {
  active: boolean;
  suspended: boolean;
  pinned: boolean;
  audible: boolean;
  dirty: boolean;
  disabled: boolean;
  floating: boolean;
}

export function mayBeSuspended(t: SleepFacts): boolean {
  return !(t.active || t.suspended || t.pinned || t.audible || t.dirty || t.disabled || t.floating);
}

export function registerSuspensionCommands(engine: BrowserEngine, settings: () => Settings, flags: TabFlags): void {
  const lastActive = new Map<string, number>();
  const touch = (id: string) => lastActive.set(id, Date.now());
  engine.tabs.on("created", (tab) => touch(tab.id));
  engine.tabs.on("activated", (id) => touch(id));
  engine.tabs.on("closed", (id) => lastActive.delete(id));

  const onScreen = (windowId: string, id: string): boolean => {
    const w = engine.windows.get(windowId);
    if (!w) return false;
    return w.visibleViews().some((v) => engine.tabs.tabOf(v.webContents)?.id === id);
  };

  const factsOf = (id: string): SleepFacts => {
    const wc = engine.tabs.webContentsOf(id);
    const windowId = engine.tabs.windowIdOf(id);
    const a = flags.audio.get(id);
    return {
      active: !!windowId && (engine.tabs.activeOf(windowId) === id || onScreen(windowId, id)),
      suspended: engine.tabs.isSuspended(id),
      pinned: flags.pinned.has(id),
      audible: !!wc && !wc.isDestroyed() && (wc.isCurrentlyAudible() || a?.playing === true),
      dirty: flags.dirty.has(id),
      disabled: flags.suspensionDisabled.has(id),
      floating: a?.floating === true,
    };
  };

  const suspendOnce = async (id: string): Promise<void> => {
    const f = factsOf(id);
    if (f.active || f.suspended) return;
    const wc = engine.tabs.webContentsOf(id);
    if (!wc || wc.isDestroyed()) return;
    if (waking.has(id) || loaded.has(id)) {
      waking.delete(id);
      loaded.delete(id);
      engine.tabs.suspend(id);
      return;
    }
    const answered = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, SNAPSHOT_TIMEOUT_MS);
      flags.snapshotWaiters.set(id, () => {
        clearTimeout(timer);
        resolve();
      });
    });
    flags.snapshots.delete(id);
    savedFrom.set(id, wc.getURL());
    void wc.executeJavaScript("window.__driftSuspension && window.__driftSuspension.capture()").catch(() => flags.snapshotWaiters.get(id)?.());
    try {
      await answered;
    } finally {
      flags.snapshotWaiters.delete(id);
    }
    if (engine.tabs.get(id) && !factsOf(id).active) engine.tabs.suspend(id);
  };

  const sleeping = new Map<string, Promise<void>>();
  const suspendNow = (id: string): Promise<void> => {
    const running = sleeping.get(id);
    if (running) return running;
    const job = suspendOnce(id).finally(() => sleeping.delete(id));
    sleeping.set(id, job);
    return job;
  };

  const waking = new Set<string>();
  const loaded = new Set<string>();
  const savedFrom = new Map<string, string>();
  const restoreNow = (id: string) => {
    const wc = engine.tabs.webContentsOf(id);
    const snapshot = flags.snapshots.get(id);
    const from = savedFrom.get(id);
    loaded.delete(id);
    flags.snapshots.delete(id);
    savedFrom.delete(id);
    if (snapshot && from && wc && !wc.isDestroyed() && samePage(from, wc.getURL())) void wc.executeJavaScript(restoreScript(snapshot)).catch(() => undefined);
  };
  const isActive = (id: string) => {
    const windowId = engine.tabs.windowIdOf(id);
    return !!windowId && engine.tabs.activeOf(windowId) === id;
  };
  engine.tabs.on("resumed", (id) => waking.add(id));
  engine.tabs.on("loading", (id, _w, loading) => {
    if (loading || !waking.has(id)) return;
    const wc = engine.tabs.webContentsOf(id);
    if (!wc || wc.isDestroyed() || wc.getURL() === "about:blank" || wc.getURL() === "") return;
    waking.delete(id);
    if (isActive(id)) restoreNow(id);
    else loaded.add(id);
  });
  engine.tabs.on("closed", (id) => {
    waking.delete(id);
    loaded.delete(id);
    savedFrom.delete(id);
  });
  engine.tabs.on("activated", (id) => {
    if (loaded.has(id)) setTimeout(() => restoreNow(id), 150).unref();
  });

  engine.commands.register("suspend_tab", {
    allow: UI,
    validate: (raw) => ({ id: str(record(raw).id, 64) }),
    handler: async (a) => {
      if (!engine.tabs.get(a.id)) throw new Error(`no tab "${a.id}"`);
      if (factsOf(a.id).active) throw new Error("cannot suspend the active tab");
      await suspendNow(a.id);
    },
  });
  engine.commands.register("resume_tab", {
    allow: UI,
    validate: (raw) => ({ id: str(record(raw).id, 64) }),
    handler: (a) => {
      if (!engine.tabs.get(a.id)) throw new Error("tab not found");
      if (!engine.tabs.resume(a.id)) throw new Error("could not wake the tab");
    },
  });
  engine.commands.register("set_tab_suspension_disabled", {
    allow: UI,
    validate: (raw) => ({ id: str(record(raw).id, 64), disabled: bool(record(raw).disabled) }),
    handler: (a) => void (a.disabled ? flags.suspensionDisabled.add(a.id) : flags.suspensionDisabled.delete(a.id)),
  });
  engine.commands.register("create_suspended_tab", {
    allow: ["chrome"],
    validate: (raw) => ({ url: str(record(raw).url, 8192), title: str(record(raw).title, 1024), incognito: bool(record(raw).incognito) }),
    handler: (a, ctx) => {
      const win = engine.windowOf(ctx.sender);
      if (!win) throw new Error("no browser window for this caller");
      return engine.tabs.createSuspended({ windowId: win.id, url: a.url, title: a.title, incognito: a.incognito });
    },
  });

  const candidates = () => engine.tabs.all().filter((t) => mayBeSuspended(factsOf(t.id)));
  const sweep = async () => {
    const s = settings();
    if (s.suspendInactiveTabs) {
      const cutoff = Date.now() - s.suspendAfterMinutes * 60_000;
      for (const t of candidates()) if ((lastActive.get(t.id) ?? Date.now()) <= cutoff) await suspendNow(t.id);
    }
    if (s.suspendUnderMemoryPressure) {
      const threshold = os.totalmem() * MEMORY_PRESSURE_RATIO;
      const metrics = new Map(processSampler.sample().map((m) => [m.pid, m.memoryBytes]));
      const pidOfTab = new Map(engine.tabs.all().map((t) => [t.id, engine.tabs.webContentsOf(t.id)?.getOSProcessId()] as const));
      const { total: inUse, share } = tabMemoryShares(pidOfTab, metrics);
      let total = inUse;
      if (total > threshold) {
        for (const t of candidates().sort((a, b) => (lastActive.get(a.id) ?? 0) - (lastActive.get(b.id) ?? 0))) {
          if (total <= threshold) break;
          await suspendNow(t.id);
          if (engine.tabs.isSuspended(t.id)) total -= share.get(t.id) ?? 0;
        }
      }
    }
  };
  const timer = setInterval(() => void sweep().catch((e) => console.error("tab sweep failed:", e)), SWEEP_INTERVAL_MS);
  timer.unref();
}
