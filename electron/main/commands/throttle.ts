import { app } from "electron";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { INJECTED } from "../injected";
import { noArgs, record, str } from "../ipc/validate";
import type { Settings } from "../settings/settings";
import { nextLevel } from "../throttle/policy";
import type { TabFlags } from "./tabFeatures";

const UI = ["chrome", "overlay", "internal"] as const;
/**
 * How often background tabs are measured. CPU is a rate between two samples, so the interval is the
 * averaging window: much shorter reports the noise of individual frames, much longer lets a tab pin a
 * core long enough for the person to hear the fan.
 */
const SWEEP_INTERVAL_MS = 10_000;

/** The host of a tab's address, or "" when it has none a rule could be written for (web schemes only). */
export function hostOf(url: string): string {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.hostname : "";
  } catch {
    return "";
  }
}

/**
 * Per-tab CPU/RAM budgets with automatic throttling. Port of throttle/mod.rs and commands/throttle.rs.
 * A background tab over its budget has its own timers and animation frames slowed one step at a time
 * (the page script patches setTimeout, setInterval and requestAnimationFrame), and gets them back the
 * moment it settles or the person returns to it. Nothing is destroyed and nothing has to reload.
 */
export function registerThrottleCommands(engine: BrowserEngine, settings: () => Settings, flags: TabFlags): void {
  engine.scripts.provide("throttle", () => INJECTED.throttle);

  const levels = new Map<string, number>();
  const push = (id: string, level: number) => {
    const wc = engine.tabs.webContentsOf(id);
    if (wc && !wc.isDestroyed()) void wc.executeJavaScript(`window.__driftThrottle && window.__driftThrottle.setLevel(${level})`).catch(() => undefined);
  };
  const announce = (id: string, level: number) => engine.broadcast("tab-throttle-changed", { id, level });
  const set = (id: string, level: number) => {
    if (level === 0) levels.delete(id);
    else levels.set(id, level);
    push(id, level);
    announce(id, level);
  };

  engine.commands.register("get_throttled_tabs", {
    allow: UI,
    validate: noArgs,
    handler: () => [...levels].filter(([, level]) => level > 0).map(([id, level]) => ({ id, level })),
  });

  // The "let this one run" escape hatch on the preview card. Not sticky: the next sweep may throttle it
  // again if it is still over budget; a permanent exemption is what a "never" rule is for.
  const release = (id: string) => {
    if ((levels.get(id) ?? 0) > 0) set(id, 0);
  };
  engine.commands.register("release_tab_throttle", { allow: UI, validate: (raw) => ({ id: str(record(raw).id, 64) }), handler: (a) => release(a.id) });

  // Coming to a tab gets a responsive page at once, not after up to a sweep of clamped timers.
  engine.tabs.on("activated", release);
  engine.tabs.on("closed", (id) => levels.delete(id));
  // A new document is a new copy of the script with its level back at 0: a throttled tab must not shed it by navigating.
  engine.tabs.on("navigated", (tab, _w, { inPage }) => {
    const level = levels.get(tab.id) ?? 0;
    if (!inPage && level > 0) setTimeout(() => push(tab.id, level), 300).unref();
  });
  engine.tabs.on("suspended", (id) => levels.delete(id));

  let previousCpu = new Map<number, number>();
  const sweep = () => {
    const s = settings();
    if (!s.tabBudgetEnabled) {
      for (const id of [...levels.keys()]) set(id, 0);
      return;
    }
    const tabs = engine.tabs.all();
    const onScreen = new Set(engine.windows.all().flatMap((w) => engine.tabs.activeOf(w.id) ?? []));
    const hasBackground = tabs.some((t) => !onScreen.has(t.id) && !engine.tabs.isSuspended(t.id));
    if (!hasBackground && levels.size === 0) return;

    // Measured by process: one renderer can hold several tabs, whose figure is then the group's.
    const metrics = new Map(app.getAppMetrics().map((m) => [m.pid, m]));
    const pidOf = (id: string) => engine.tabs.webContentsOf(id)?.getOSProcessId();
    const users = new Map<number, number>();
    for (const t of tabs) {
      const pid = pidOf(t.id);
      if (pid) users.set(pid, (users.get(pid) ?? 0) + 1);
    }
    const nextCpu = new Map<number, number>();
    for (const t of tabs) {
      const current = levels.get(t.id) ?? 0;
      let wanted = 0;
      if (!onScreen.has(t.id) && !engine.tabs.isSuspended(t.id)) {
        const pid = pidOf(t.id);
        const m = pid ? metrics.get(pid) : undefined;
        const wc = engine.tabs.webContentsOf(t.id);
        const first = pid !== undefined && !previousCpu.has(pid);
        if (pid && m) nextCpu.set(pid, m.cpu.percentCPUUsage);
        wanted = nextLevel(
          current,
          {
            host: hostOf(t.url),
            // The engine reports CPU as a rate since its last reading; the first reading has no earlier one to be a rate against.
            cpuPercent: m && !first ? m.cpu.percentCPUUsage : null,
            memoryBytes: m ? m.memory.workingSetSize * 1024 : null,
            audible: !!wc && !wc.isDestroyed() && (wc.isCurrentlyAudible() || flags.audio.get(t.id)?.playing === true),
            protectedTab: flags.pinned.has(t.id) || flags.suspensionDisabled.has(t.id),
            sharedProcess: !!pid && (users.get(pid) ?? 0) > 1,
          },
          { cpuPercent: s.tabCpuBudgetPercent, memoryMb: s.tabMemoryBudgetMb },
          s.tabBudgetRules,
        );
      }
      if (wanted !== current) set(t.id, wanted);
    }
    previousCpu = nextCpu;
  };
  const timer = setInterval(() => {
    try {
      sweep();
    } catch (e) {
      console.error("tab budget sweep failed:", e);
    }
  }, SWEEP_INTERVAL_MS);
  timer.unref();
}
