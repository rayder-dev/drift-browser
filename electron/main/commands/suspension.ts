import { app } from "electron";
import os from "node:os";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { bool, record, str } from "../ipc/validate";
import type { Settings } from "../settings/settings";
import type { TabFlags } from "./tabFeatures";

// Port of commands/suspension.rs and suspend_tab_impl / resume_tab_impl in commands/tabs.rs:
// putting tabs to sleep to free memory, and waking them with their scroll position and form values.

const UI = ["chrome", "overlay", "internal"] as const;
/** How long a page gets to hand over its state before the tab sleeps without it. */
const SNAPSHOT_TIMEOUT_MS = 3000;
const SWEEP_INTERVAL_MS = 30_000;
/** Share of the computer's memory the tabs may use together before background tabs are put to sleep. */
const MEMORY_PRESSURE_RATIO = 0.5;

/** Script that puts a saved scroll position and form values back; anything missing from the page is skipped. */
export function restoreScript(snapshotJson: string): string {
  let literal = "null";
  try {
    literal = JSON.stringify(JSON.parse(snapshotJson));
  } catch {
    /* an unreadable snapshot restores nothing */
  }
  return `(function () {
  var snapshot;
  try { snapshot = ${literal}; } catch (e) { return; }
  if (!snapshot) return;
  (snapshot.formValues || []).forEach(function (entry) {
    var key = entry[0], value = entry[1], kind = entry[2];
    var el = document.getElementsByName(key)[0] || document.getElementById(key);
    if (!el) return;
    if (kind === 'checked') { el.checked = !!value; } else { el.value = value; }
  });
  window.scrollTo(snapshot.scrollX || 0, snapshot.scrollY || 0);
})();`;
}

export interface SleepFacts {
  active: boolean;
  suspended: boolean;
  pinned: boolean;
  audible: boolean;
  dirty: boolean;
  disabled: boolean;
}

/** Whether a tab may be put to sleep now, whatever its age: out of sight, silent, nothing unsaved, not opted out. */
export function mayBeSuspended(t: SleepFacts): boolean {
  return !(t.active || t.suspended || t.pinned || t.audible || t.dirty || t.disabled);
}

export function registerSuspensionCommands(engine: BrowserEngine, settings: () => Settings, flags: TabFlags): void {
  const lastActive = new Map<string, number>();
  const touch = (id: string) => lastActive.set(id, Date.now());
  engine.tabs.on("created", (tab) => touch(tab.id));
  engine.tabs.on("activated", (id) => touch(id));
  engine.tabs.on("closed", (id) => lastActive.delete(id));

  const factsOf = (id: string): SleepFacts => {
    const wc = engine.tabs.webContentsOf(id);
    const windowId = engine.tabs.windowIdOf(id);
    const a = flags.audio.get(id);
    return {
      active: !!windowId && engine.tabs.activeOf(windowId) === id,
      suspended: engine.tabs.isSuspended(id),
      pinned: flags.pinned.has(id),
      audible: !!wc && !wc.isDestroyed() && (wc.isCurrentlyAudible() || a?.playing === true),
      dirty: flags.dirty.has(id),
      disabled: flags.suspensionDisabled.has(id),
    };
  };

  /** Asks the page for its scroll and form state and waits for the answer (or gives up), then puts the tab to sleep. */
  const suspendNow = async (id: string): Promise<void> => {
    const f = factsOf(id);
    if (f.active || f.suspended) return;
    const wc = engine.tabs.webContentsOf(id);
    if (!wc || wc.isDestroyed()) return;
    // A page that has not been put back yet has nothing new to say: keep what it was woken with.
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
    try {
      await wc.executeJavaScript("window.__driftSuspension && window.__driftSuspension.capture()");
      await answered;
    } catch {
      /* a page that cannot answer (an error page, a PDF) sleeps without its state */
    } finally {
      flags.snapshotWaiters.delete(id);
    }
    // The person may have gone to the tab while it was answering.
    if (engine.tabs.get(id) && !factsOf(id).active) engine.tabs.suspend(id);
  };

  // A woken page gets its scroll position and form values back once it has loaded. A page that is not
  // on screen has no size to scroll in, so it waits until the person goes to the tab.
  const waking = new Set<string>();
  const loaded = new Set<string>();
  const restoreNow = (id: string) => {
    const wc = engine.tabs.webContentsOf(id);
    const snapshot = flags.snapshots.get(id);
    loaded.delete(id);
    flags.snapshots.delete(id);
    if (snapshot && wc && !wc.isDestroyed()) void wc.executeJavaScript(restoreScript(snapshot)).catch(() => undefined);
  };
  const isActive = (id: string) => {
    const windowId = engine.tabs.windowIdOf(id);
    return !!windowId && engine.tabs.activeOf(windowId) === id;
  };
  engine.tabs.on("resumed", (id) => waking.add(id));
  engine.tabs.on("loading", (id, _w, loading) => {
    if (loading || !waking.has(id)) return;
    const wc = engine.tabs.webContentsOf(id);
    // The blank page the scripts are installed on stops loading too; the real one is what gets the state back.
    if (!wc || wc.isDestroyed() || wc.getURL() === "about:blank" || wc.getURL() === "") return;
    waking.delete(id);
    if (isActive(id)) restoreNow(id);
    else loaded.add(id);
  });
  engine.tabs.on("closed", (id) => {
    waking.delete(id);
    loaded.delete(id);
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
      engine.tabs.resume(a.id);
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

  // Every half minute: tabs idle for too long, then tabs to release if the browser uses too much memory.
  const candidates = () => engine.tabs.all().filter((t) => mayBeSuspended(factsOf(t.id)));
  const sweep = async () => {
    const s = settings();
    if (s.suspendInactiveTabs) {
      const cutoff = Date.now() - s.suspendAfterMinutes * 60_000;
      for (const t of candidates()) if ((lastActive.get(t.id) ?? Date.now()) <= cutoff) await suspendNow(t.id);
    }
    if (s.suspendUnderMemoryPressure) {
      const threshold = os.totalmem() * MEMORY_PRESSURE_RATIO;
      const metrics = new Map(app.getAppMetrics().map((m) => [m.pid, m.memory.workingSetSize * 1024]));
      const pidOf = (id: string) => engine.tabs.webContentsOf(id)?.getOSProcessId();
      const pids = new Set(engine.tabs.all().flatMap((t) => pidOf(t.id) ?? []));
      let total = 0;
      for (const pid of pids) total += metrics.get(pid) ?? 0;
      if (total > threshold) {
        for (const t of candidates().sort((a, b) => (lastActive.get(a.id) ?? 0) - (lastActive.get(b.id) ?? 0))) {
          if (total <= threshold) break;
          const pid = pidOf(t.id);
          await suspendNow(t.id);
          if (pid && engine.tabs.isSuspended(t.id)) total -= metrics.get(pid) ?? 0;
        }
      }
    }
  };
  const timer = setInterval(() => void sweep().catch((e) => console.error("tab sweep failed:", e)), SWEEP_INTERVAL_MS);
  timer.unref();
}
