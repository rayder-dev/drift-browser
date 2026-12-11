import { clipboard, screen, type WebContents } from "electron";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { processSampler } from "../engine/ProcessSampler";
import { bool, noArgs, record, str } from "../ipc/validate";
import type { SettingsStore } from "../settings/settings";

const ZOOM_MIN = 0.25;
const ZOOM_MAX = 5;
const WHEEL_ZOOM_STEP = 0.1;
const THUMBNAIL_WIDTH = 320;
const MAX_SNAPSHOT_BYTES = 512 * 1024;

function physicalToDip(p: { x: number; y: number }): { x: number; y: number } {
  if (process.platform === "win32" || process.platform === "linux") {
    const dip = screen.screenToDipPoint(p);
    return { x: Math.round(dip.x), y: Math.round(dip.y) };
  }
  const f = screen.getDisplayNearestPoint(p).scaleFactor || 1;
  return { x: Math.round(p.x / f), y: Math.round(p.y / f) };
}

export class TabFlags {
  readonly pinned = new Set<string>();
  readonly muted = new Set<string>();
  readonly zoom = new Map<string, number>();
  readonly suspensionDisabled = new Set<string>();
  readonly audio = new Map<string, MediaState>();
  readonly audioFrames = new Map<string, Map<string, MediaState>>();
  readonly dirty = new Set<string>();
  readonly snapshots = new Map<string, string>();
  readonly snapshotWaiters = new Map<string, () => void>();

  forget(id: string): void {
    this.snapshotWaiters.delete(id);
    this.snapshots.delete(id);
    this.pinned.delete(id);
    this.muted.delete(id);
    this.zoom.delete(id);
    this.suspensionDisabled.delete(id);
    this.audio.delete(id);
    this.audioFrames.delete(id);
    this.dirty.delete(id);
  }
}

export interface MediaState {
  playing: boolean;
  everPlayed: boolean;
  floating: boolean;
}

const FRAME_MEDIA_PROBE = `(function () {
  var media = [];
  (function walk(root) {
    try {
      var found = root.querySelectorAll('video, audio');
      for (var i = 0; i < found.length; i++) media.push(found[i]);
      var all = root.querySelectorAll('*');
      for (var j = 0; j < all.length; j++) if (all[j].shadowRoot) walk(all[j].shadowRoot);
    } catch (e) {}
  })(document);
  var floating = document.pictureInPictureElement ? 4 : 0;
  var level = 0;
  for (var k = 0; k < media.length; k++) {
    var el = media[k];
    var playing = !el.paused && !el.ended;
    if (playing && !el.muted && el.volume > 0) return floating + 2;
    if (playing || el.currentTime > 0) level = 1;
  }
  return floating + level;
})()`;

export function browserProcessKind(type: string, service: string): "browser" | "graphics" | "network" | "interface" | "other" {
  if (type === "Browser") return "browser";
  if (type === "GPU") return "graphics";
  if (type === "Tab") return "interface";
  if (type === "Utility" && /network/i.test(service)) return "network";
  return "other";
}

export function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? `${u.protocol}//${u.hostname}` : null;
  } catch {
    return null;
  }
}

export function registerTabFeatureCommands(engine: BrowserEngine, settings: SettingsStore, flags: TabFlags): void {
  const chromeOnly = ["chrome"] as const;
  const from = ["chrome", "overlay", "internal"] as const;
  const id64 = (raw: unknown) => ({ id: str(record(raw).id, 64) });

  const wcOf = (id: string): WebContents => {
    const wc = engine.tabs.webContentsOf(id);
    if (!wc || wc.isDestroyed()) throw new Error("tab webview not found");
    return wc;
  };
  const toTabWindow = (id: string, event: string, payload: unknown) => {
    const info = engine.tabs.windowIdOf(id);
    if (info) engine.windows.get(info)?.send(event, payload);
  };
  const windowOf = (sender: WebContents) => {
    const win = engine.windowOf(sender);
    if (!win) throw new Error("no browser window for this caller");
    return win;
  };

  engine.tabs.on("closed", (id) => {
    flags.forget(id);
    stopAutoReload(id);
  });

  engine.commands.register("set_tab_pinned", {
    allow: chromeOnly,
    validate: (raw) => ({ id: str(record(raw).id, 64), pinned: bool(record(raw).pinned) }),
    handler: (a) => {
      if (!engine.tabs.get(a.id)) return;
      if (a.pinned) flags.pinned.add(a.id);
      else flags.pinned.delete(a.id);
    },
  });

  engine.commands.register("set_tab_muted", {
    allow: from,
    validate: (raw) => ({ id: str(record(raw).id, 64), muted: bool(record(raw).muted) }),
    handler: (a) => {
      if (!engine.tabs.get(a.id)) throw new Error(`no tab "${a.id}"`);
      if (a.muted) flags.muted.add(a.id);
      else flags.muted.delete(a.id);
      toTabWindow(a.id, "tab-muted-changed", { id: a.id, muted: a.muted });
      engine.tabs.webContentsOf(a.id)?.setAudioMuted(a.muted);
    },
  });

  engine.commands.register("list_audible_tabs", {
    allow: from,
    validate: noArgs,
    handler: () => {
      const rows: { id: string; title: string; url: string; playing: boolean; muted: boolean; incognito: boolean }[] = [];
      for (const windowId of engine.windows.all().map((w) => w.id)) {
        for (const t of engine.tabs.list(windowId)) {
          const wc = engine.tabs.webContentsOf(t.id);
          const a = flags.audio.get(t.id);
          const playing = !!wc && !wc.isDestroyed() && (wc.isCurrentlyAudible() || a?.playing === true);
          if (playing || a?.everPlayed) rows.push({ id: t.id, title: t.title, url: t.url, playing, muted: flags.muted.has(t.id), incognito: t.incognito });
        }
      }
      return rows;
    },
  });

  engine.commands.register("go_to_tab", {
    allow: from,
    validate: id64,
    handler: (a) => {
      const windowId = engine.tabs.windowIdOf(a.id);
      const win = windowId ? engine.windows.get(windowId) : undefined;
      if (!win) throw new Error(`no tab "${a.id}"`);
      if (win.base.isMinimized()) win.base.restore();
      win.base.focus();
      win.send("select-tab", a.id);
    },
  });

  const noteFrameAudio = (tabId: string, frame: string, state: MediaState) => {
    const frames = flags.audioFrames.get(tabId) ?? new Map<string, MediaState>();
    const before = frames.get(frame);
    if (before && before.playing === state.playing && before.everPlayed === state.everPlayed && before.floating === state.floating) return;
    frames.set(frame, state);
    if (frames.size > 64) frames.delete(frames.keys().next().value as string);
    flags.audioFrames.set(tabId, frames);
    const all = [...frames.values()];
    const playing = all.some((f) => f.playing);
    const everPlayed = all.some((f) => f.everPlayed);
    flags.audio.set(tabId, { playing, everPlayed, floating: all.some((f) => f.floating) });
    engine.broadcast("tab-audio-changed", { id: tabId, playing, everPlayed });
  };
  engine.scripts.handle("report_typing_focus", (ctx, args, caller) => {
    engine.tabs.setEditableFocus(ctx.tabId, caller.isTop, args.editable === true);
  });
  engine.commands.register("typing_key", {
    allow: ["internal"],
    validate: (raw) => {
      const kind = record(raw).kind;
      if (kind !== "key" && kind !== "space" && kind !== "return" && kind !== "back") throw new Error("unknown kind of key");
      return { kind };
    },
    handler: (a, ctx) => {
      engine.windowOf(ctx.sender)?.send("typing-sound", { kind: a.kind });
    },
  });
  engine.scripts.handle("report_tab_audio", (ctx, args) => {
    const frame = typeof args.frame === "string" && args.frame !== "" ? args.frame.slice(0, 32) : "top";
    noteFrameAudio(ctx.tabId, frame, { playing: args.playing === true, everPlayed: args.everPlayed === true, floating: args.floating === true });
  });
  const sweepFrames = async () => {
    for (const windowId of engine.windows.all().map((w) => w.id)) {
      for (const t of engine.tabs.list(windowId)) {
        const wc = engine.tabs.webContentsOf(t.id);
        if (!wc || wc.isDestroyed()) continue;
        let frames: Electron.WebFrameMain[];
        try {
          frames = wc.mainFrame.framesInSubtree.filter((f) => f !== wc.mainFrame && !f.detached);
        } catch {
          continue;
        }
        if (frames.length === 0) {
          if (flags.audioFrames.get(t.id)?.has("frames")) noteFrameAudio(t.id, "frames", { playing: false, everPlayed: flags.audioFrames.get(t.id)?.get("frames")?.everPlayed ?? false, floating: false });
          continue;
        }
        const levels = await Promise.all(
          frames.map((f) => Promise.race([f.executeJavaScript(FRAME_MEDIA_PROBE) as Promise<number>, new Promise<number>((r) => setTimeout(() => r(0), 400))]).catch(() => 0)),
        );
        const answers = levels.map((l) => (typeof l === "number" ? l : 0));
        const level = Math.max(0, ...answers.map((l) => l % 4));
        if (!engine.tabs.get(t.id)) continue;
        const kept = flags.audioFrames.get(t.id)?.get("frames")?.everPlayed ?? false;
        noteFrameAudio(t.id, "frames", { playing: level === 2, everPlayed: kept || level > 0, floating: answers.some((l) => l >= 4) });
      }
    }
  };
  let sweeping = false;
  setInterval(() => {
    if (sweeping) return;
    sweeping = true;
    void sweepFrames()
      .catch(() => undefined)
      .finally(() => {
        sweeping = false;
      });
  }, 4000).unref();
  engine.tabs.on("navigated", (tab, _windowId, e) => {
    if (e.inPage) return;
    flags.dirty.delete(tab.id);
    if (!flags.audio.has(tab.id)) return;
    flags.audio.delete(tab.id);
    flags.audioFrames.delete(tab.id);
    engine.broadcast("tab-audio-changed", { id: tab.id, playing: false, everPlayed: false });
  });
  engine.scripts.handle("save_tab_snapshot", (ctx, args, from) => {
    const waiter = flags.snapshotWaiters.get(ctx.tabId);
    if (!waiter || !from.isTop) return;
    if (typeof args.data === "string" && args.data.length <= MAX_SNAPSHOT_BYTES) flags.snapshots.set(ctx.tabId, args.data);
    else flags.snapshots.delete(ctx.tabId);
    waiter();
  });
  engine.scripts.handle("report_tab_dirty", (ctx, args, from) => {
    if (!from.isTop) return;
    if (args.dirty === true) flags.dirty.add(ctx.tabId);
    else flags.dirty.delete(ctx.tabId);
  });

  const clampZoom = (f: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, f));

  const rememberForSite = (id: string, factor: number) => {
    const info = engine.tabs.get(id);
    const origin = info && !info.incognito ? originOf(info.url) : null;
    const s = settings.get();
    if (!origin || !s.rememberZoomPerSite) return;
    const siteZoom = { ...s.siteZoom };
    if (Math.abs(factor - s.defaultZoom) < Number.EPSILON) delete siteZoom[origin];
    else siteZoom[origin] = factor;
    engine.broadcast("settings-changed", settings.update({ siteZoom }));
  };

  const factorForLoad = (id: string, url: string): number | undefined => {
    const s = settings.get();
    const origin = originOf(url);
    const site = s.rememberZoomPerSite && origin ? s.siteZoom[origin] : undefined;
    if (site !== undefined) {
      flags.zoom.set(id, site);
      return site;
    }
    if (s.rememberZoomPerSite) {
      const current = flags.zoom.get(id);
      flags.zoom.set(id, s.defaultZoom);
      const unchanged = current === undefined ? s.defaultZoom === 1 : Math.abs(current - s.defaultZoom) < 1e-9;
      return unchanged ? undefined : s.defaultZoom;
    }
    return flags.zoom.get(id) ?? (s.defaultZoom !== 1 ? s.defaultZoom : undefined);
  };

  const isBrowserPage = (id: string) => (engine.tabs.get(id)?.url ?? "").startsWith("browser://");
  engine.tabs.onInternalView((wc, info) => {
    flags.zoom.delete(info.id);
    wc.on("zoom-changed", (_e, direction) => {
      const next = clampZoom((flags.zoom.get(info.id) ?? 1) + (direction === "in" ? WHEEL_ZOOM_STEP : -WHEEL_ZOOM_STEP));
      const rounded = Math.round(next * 100) / 100;
      flags.zoom.set(info.id, rounded);
      applyZoom(info.id, rounded);
    });
  });

  const applyZoom = (id: string, factor: number) => {
    const wc = engine.tabs.webContentsOf(id);
    if (wc && !wc.isDestroyed()) wc.setZoomFactor(factor);
    toTabWindow(id, "tab-zoom-changed", { id, factor });
  };

  engine.tabs.on("navigated", (tab, _w, { inPage }) => {
    if (inPage || tab.url.startsWith("browser://")) return;
    const factor = factorForLoad(tab.id, tab.url);
    const wc = engine.tabs.webContentsOf(tab.id);
    if (wc && !wc.isDestroyed()) wc.setZoomFactor(factor ?? 1);
    if (factor !== undefined) toTabWindow(tab.id, "tab-zoom-changed", { id: tab.id, factor });
  });

  engine.tabs.onView((wc, info) => {
    wc.on("zoom-changed", (_e, direction) => {
      const next = clampZoom((flags.zoom.get(info.id) ?? wc.getZoomFactor()) + (direction === "in" ? WHEEL_ZOOM_STEP : -WHEEL_ZOOM_STEP));
      const rounded = Math.round(next * 100) / 100;
      flags.zoom.set(info.id, rounded);
      rememberForSite(info.id, rounded);
      applyZoom(info.id, rounded);
    });
    if (flags.muted.has(info.id)) wc.setAudioMuted(true);
  });

  engine.commands.register("set_zoom", {
    allow: from,
    validate: (raw) => {
      const f = record(raw).factor;
      if (typeof f !== "number" || !Number.isFinite(f)) throw new Error("expected a zoom factor");
      return { id: str(record(raw).id, 64), factor: clampZoom(f) };
    },
    handler: (a) => {
      wcOf(a.id);
      flags.zoom.set(a.id, a.factor);
      if (!isBrowserPage(a.id)) rememberForSite(a.id, a.factor);
      applyZoom(a.id, a.factor);
    },
  });
  engine.commands.register("get_zoom", {
    allow: from,
    validate: id64,
    handler: (a) => {
      if (isBrowserPage(a.id)) return flags.zoom.get(a.id) ?? 1;
      const wc = engine.tabs.webContentsOf(a.id);
      return flags.zoom.get(a.id) ?? (wc && !wc.isDestroyed() ? wc.getZoomFactor() : settings.get().defaultZoom);
    },
  });
  engine.commands.register("reset_zoom", {
    allow: from,
    validate: id64,
    handler: (a) => {
      const factor = settings.get().defaultZoom;
      wcOf(a.id);
      flags.zoom.set(a.id, factor);
      if (!isBrowserPage(a.id)) rememberForSite(a.id, factor);
      applyZoom(a.id, factor);
    },
  });

  const findCall = (id: string, call: string) => void wcOf(id).executeJavaScript(`window.__driftFind && window.__driftFind.${call}`).catch(() => undefined);
  engine.commands.register("find_in_page", {
    allow: from,
    validate: (raw) => ({ id: str(record(raw).id, 64), query: str(record(raw).query, 1000) }),
    handler: (a) => {
      const labels = settings.resolvedUiLanguage() === "ru" ? { of: "из", none: "Нет совпадений" } : { of: "of", none: "No results" };
      findCall(a.id, `search(${JSON.stringify(a.query)}, ${JSON.stringify(labels)})`);
    },
  });
  engine.commands.register("find_next", { allow: from, validate: id64, handler: (a) => findCall(a.id, "next()") });
  engine.commands.register("find_prev", { allow: from, validate: id64, handler: (a) => findCall(a.id, "prev()") });
  engine.commands.register("clear_find", { allow: from, validate: id64, handler: (a) => findCall(a.id, "clear()") });

  engine.commands.register("hard_reload", { allow: from, validate: id64, handler: (a) => wcOf(a.id).reloadIgnoringCache() });
  engine.commands.register("stop", { allow: from, validate: id64, handler: (a) => wcOf(a.id).stop() });
  engine.commands.register("reset_tab_to_newtab", { allow: from, validate: id64, handler: (a) => engine.tabs.navigate(a.id, "browser://newtab") });

  const autoReload = new Map<string, { seconds: number; timer: NodeJS.Timeout }>();
  function stopAutoReload(id: string): void {
    const r = autoReload.get(id);
    if (r) clearInterval(r.timer);
    autoReload.delete(id);
  }
  engine.commands.register("set_tab_auto_reload", {
    allow: from,
    validate: (raw) => {
      const s = record(raw).intervalSeconds;
      if (s !== null && s !== undefined && (typeof s !== "number" || !Number.isInteger(s) || s < 1 || s > 86400)) throw new Error("expected seconds");
      return { id: str(record(raw).id, 64), seconds: (s ?? null) as number | null };
    },
    handler: (a) => {
      wcOf(a.id);
      stopAutoReload(a.id);
      if (a.seconds === null) return;
      const timer = setInterval(() => {
        const wc = engine.tabs.webContentsOf(a.id);
        if (wc && !wc.isDestroyed()) wc.reload();
        else stopAutoReload(a.id);
      }, a.seconds * 1000);
      timer.unref();
      autoReload.set(a.id, { seconds: a.seconds, timer });
    },
  });
  engine.commands.register("get_tab_auto_reload", { allow: from, validate: id64, handler: (a) => autoReload.get(a.id)?.seconds ?? null });

  const FALLBACK_WINDOW_MS = 30_000;
  const httpFallback = new Map<string, number>();
  engine.commands.register("expect_http_fallback", {
    allow: ["chrome", "internal"],
    validate: (raw) => ({ url: str(record(raw).url, 8192) }),
    handler: (a) => {
      const now = Date.now();
      for (const [url, until] of httpFallback) if (until < now) httpFallback.delete(url);
      let key: string;
      try {
        key = new URL(a.url).href;
      } catch {
        return;
      }
      httpFallback.set(key, now + FALLBACK_WINDOW_MS);
    },
  });
  engine.tabs.onView((wc, info) => {
    wc.on("did-fail-load", (_e, code, _desc, url, isMainFrame) => {
      const until = httpFallback.get(url);
      if (!isMainFrame || until === undefined) return;
      httpFallback.delete(url);
      if (code === -3 || until < Date.now() || !url.startsWith("https://")) return;
      engine.tabs.navigate(info.id, `http://${url.slice("https://".length)}`);
    });
    wc.on("did-navigate", (_e, url) => void httpFallback.delete(url));
  });

  engine.commands.register("navigate_internal", {
    allow: from,
    validate: (raw) => {
      const page = record(raw).page;
      if (page !== "hidden" && page !== "bookmarks") throw new Error("unknown page");
      return { page };
    },
    handler: (a, ctx) => {
      const active = engine.tabs.activeOf(windowOf(ctx.sender).id);
      if (active) engine.tabs.navigate(active, `browser://${a.page}`);
    },
  });

  engine.commands.register("navigate_own_tab", {
    allow: ["internal"],
    validate: (raw) => ({ url: str(record(raw).url, 8192) }),
    handler: (a, ctx) => {
      const tab = engine.tabs.tabOf(ctx.sender);
      if (!tab) throw new Error("not called from a tab");
      engine.tabs.navigate(tab.id, a.url);
    },
  });

  engine.commands.register("list_recently_closed", { allow: chromeOnly, validate: noArgs, handler: (_a, ctx) => engine.tabs.recentlyClosed(windowOf(ctx.sender).id) });
  engine.commands.register("reopen_closed_tab", { allow: chromeOnly, validate: noArgs, handler: (_a, ctx) => engine.tabs.reopenClosed(windowOf(ctx.sender).id) });

  engine.commands.register("list_window_tabs", {
    allow: chromeOnly,
    validate: noArgs,
    handler: (_a, ctx) => {
      const win = windowOf(ctx.sender);
      const tabs = engine.tabs.list(win.id);
      const marked = (set: Set<string>) => tabs.filter((t) => set.has(t.id)).map((t) => t.id);
      return {
        tabs,
        active: engine.tabs.activeOf(win.id) ?? null,
        startUrl: win.startUrl,
        pinned: marked(flags.pinned),
        muted: marked(flags.muted),
        suspensionDisabled: marked(flags.suspensionDisabled),
      };
    },
  });

  engine.commands.register("open_new_window", {
    allow: chromeOnly,
    validate: (raw) => {
      const r = record(raw);
      const url = r.url === null || r.url === undefined ? undefined : str(r.url, 8192);
      return { incognito: bool(r.incognito), url: url && /^https?:\/\//i.test(url) ? url : undefined };
    },
    handler: async (a, ctx) => {
      const source = windowOf(ctx.sender);
      const b = source.base.getBounds();
      const size = source.base.isMaximized() ? { width: Math.round(b.width * 0.75), height: Math.round(b.height * 0.75) } : { width: b.width, height: b.height };
      await engine.createWindow({ incognito: a.incognito, startUrl: a.url, bounds: { x: b.x + 32, y: b.y + 32, ...size } });
    },
  });

  engine.commands.register("detach_tab", {
    allow: chromeOnly,
    validate: (raw) => {
      const r = record(raw);
      const n = (v: unknown) => {
        if (typeof v !== "number" || !Number.isFinite(v)) throw new Error("expected a position");
        return Math.round(v);
      };
      return { id: str(r.id, 64), x: n(r.x), y: n(r.y) };
    },
    handler: async (a, ctx) => {
      const source = windowOf(ctx.sender);
      const info = engine.tabs.get(a.id);
      if (!info || engine.tabs.windowIdOf(a.id) !== source.id) throw new Error("no such tab");
      if (engine.tabs.list(source.id).length <= 1) return;
      const b = source.base.getBounds();
      const at = physicalToDip({ x: a.x, y: a.y });
      try {
        await engine.createWindow({
          incognito: info.incognito,
          bounds: { x: at.x - 80, y: at.y - 20, width: b.width, height: b.height },
          beforeLoad: (win) => {
            if (info.incognito) win.privateKey = source.privateKey;
            engine.tabs.moveToWindow(a.id, win.id);
          },
        });
      } catch (e) {
        try {
          if (engine.tabs.get(a.id)) engine.tabs.moveToWindow(a.id, source.id);
        } catch {
          void 0;
        }
        throw e;
      }
      const next = engine.tabs.activeOf(source.id) ?? null;
      source.send("tab-detached", { id: a.id, next });
    },
  });

  engine.commands.register("save_window_geometry", {
    allow: chromeOnly,
    validate: noArgs,
    handler: (_a, ctx) => {
      const w = windowOf(ctx.sender).base;
      if (w.isMinimized()) return;
      if (w.isFullScreen()) return;
      const b = w.isMaximized() ? w.getNormalBounds() : w.getBounds();
      settings.update({ windowGeometry: { x: b.x, y: b.y, width: b.width, height: b.height, maximized: w.isMaximized() } });
    },
  });

  engine.commands.register("read_clipboard_text", {
    allow: chromeOnly,
    validate: noArgs,
    handler: async () => {
      const text = await clipboard.readText();
      return text === "" ? null : text;
    },
  });

  const captureThumbnail = async (id: string) => {
    const info = engine.tabs.windowIdOf(id);
    const wc = engine.tabs.webContentsOf(id);
    if (!info || !wc || wc.isDestroyed() || engine.tabs.activeOf(info) !== id) return;
    try {
      const img = (await wc.capturePage()).resize({ width: THUMBNAIL_WIDTH });
      if (img.isEmpty()) return;
      toTabWindow(id, "tab-thumbnail", { id, dataUrl: `data:image/jpeg;base64,${img.toJPEG(70).toString("base64")}` });
    } catch {
      void 0;
    }
  };
  engine.commands.register("request_thumbnail", { allow: from, validate: id64, handler: (a) => captureThumbnail(a.id) });
  engine.tabs.on("loading", (id, _w, loading) => {
    if (!loading) setTimeout(() => void captureThumbnail(id), 600).unref();
  });

  engine.commands.register("get_tab_memory", {
    allow: from,
    validate: noArgs,
    handler: () => {
      const metrics = new Map(processSampler.sample().map((m) => [m.pid, m]));
      const rows: { id: string; bytes: number; shared: boolean; cpuPercent: number | null }[] = [];
      const users = new Map<number, number>();
      const tabs = engine.windows.all().flatMap((w) => engine.tabs.list(w.id));
      for (const t of tabs) {
        const pid = engine.tabs.webContentsOf(t.id)?.getOSProcessId();
        if (pid) users.set(pid, (users.get(pid) ?? 0) + 1);
      }
      for (const t of tabs) {
        const pid = engine.tabs.webContentsOf(t.id)?.getOSProcessId();
        const m = pid ? metrics.get(pid) : undefined;
        if (pid && m) rows.push({ id: t.id, bytes: m.memoryBytes, shared: (users.get(pid) ?? 0) > 1, cpuPercent: m.cpuPercent });
      }
      return rows;
    },
  });

  engine.commands.register("get_browser_processes", {
    allow: from,
    validate: noArgs,
    handler: () => {
      const tabPids = new Set<number>();
      for (const w of engine.windows.all()) {
        for (const t of engine.tabs.list(w.id)) {
          const pid = engine.tabs.webContentsOf(t.id)?.getOSProcessId();
          if (pid) tabPids.add(pid);
        }
      }
      const rows: { pid: number; kind: string; bytes: number; cpuPercent: number | null }[] = [];
      for (const m of processSampler.sample()) {
        if (tabPids.has(m.pid)) continue;
        rows.push({ pid: m.pid, kind: browserProcessKind(m.type, m.service), bytes: m.memoryBytes, cpuPercent: m.cpuPercent });
      }
      return rows;
    },
  });

  engine.commands.register("end_tab_process", { allow: from, validate: id64, handler: (a) => wcOf(a.id).forcefullyCrashRenderer() });
}
