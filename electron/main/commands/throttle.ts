import type { BrowserEngine } from "../engine/BrowserEngine";
import { processSampler } from "../engine/ProcessSampler";
import { INJECTED } from "../injected";
import { noArgs, record, str } from "../ipc/validate";
import type { Settings } from "../settings/settings";
import { nextLevel } from "../throttle/policy";
import type { TabFlags } from "./tabFeatures";

const UI = ["chrome", "overlay", "internal"] as const;
const SWEEP_INTERVAL_MS = 10_000;

export function hostOf(url: string): string {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.hostname : "";
  } catch {
    return "";
  }
}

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

  const release = (id: string) => {
    if ((levels.get(id) ?? 0) > 0) set(id, 0);
  };
  engine.commands.register("release_tab_throttle", { allow: UI, validate: (raw) => ({ id: str(record(raw).id, 64) }), handler: (a) => release(a.id) });

  engine.tabs.on("activated", release);
  engine.tabs.on("closed", (id) => levels.delete(id));
  engine.tabs.on("navigated", (tab, _w, { inPage }) => {
    if (inPage || (levels.get(tab.id) ?? 0) === 0) return;
    setTimeout(() => {
      const level = levels.get(tab.id) ?? 0;
      if (level > 0) push(tab.id, level);
    }, 300).unref();
  });
  engine.tabs.on("suspended", (id) => {
    if (levels.delete(id)) announce(id, 0);
  });

  const sweep = () => {
    const s = settings();
    if (!s.tabBudgetEnabled) {
      for (const id of [...levels.keys()]) set(id, 0);
      return;
    }
    const tabs = engine.tabs.all();
    const onScreen = new Set(
      engine.windows.all().flatMap((w) => {
        const seen = w.visibleViews().flatMap((v) => engine.tabs.tabOf(v.webContents)?.id ?? []);
        const front = engine.tabs.activeOf(w.id);
        return front ? [front, ...seen] : seen;
      }),
    );
    const hasBackground = tabs.some((t) => !onScreen.has(t.id) && !engine.tabs.isSuspended(t.id));
    if (!hasBackground && levels.size === 0) return;

    const metrics = new Map(processSampler.sample().map((m) => [m.pid, m]));
    const pidOf = (id: string) => engine.tabs.webContentsOf(id)?.getOSProcessId();
    const users = new Map<number, number>();
    for (const t of tabs) {
      const pid = pidOf(t.id);
      if (pid) users.set(pid, (users.get(pid) ?? 0) + 1);
    }
    for (const t of tabs) {
      const current = levels.get(t.id) ?? 0;
      let wanted = 0;
      if (!onScreen.has(t.id) && !engine.tabs.isSuspended(t.id)) {
        const pid = pidOf(t.id);
        const m = pid ? metrics.get(pid) : undefined;
        const wc = engine.tabs.webContentsOf(t.id);
        wanted = nextLevel(
          current,
          {
            host: hostOf(t.url),
            cpuPercent: m?.smoothedCpu ?? null,
            memoryBytes: m ? m.memoryBytes : null,
            audible: !!wc && !wc.isDestroyed() && (wc.isCurrentlyAudible() || flags.audio.get(t.id)?.playing === true),
            protectedTab: flags.pinned.has(t.id) || flags.suspensionDisabled.has(t.id) || flags.audio.get(t.id)?.floating === true,
            sharedProcess: !!pid && (users.get(pid) ?? 0) > 1,
          },
          { cpuPercent: s.tabCpuBudgetPercent, memoryMb: s.tabMemoryBudgetMb },
          s.tabBudgetRules,
        );
      }
      if (wanted !== current) set(t.id, wanted);
    }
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
