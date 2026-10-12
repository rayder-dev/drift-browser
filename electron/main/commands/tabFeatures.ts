import { clipboard, type WebContents } from "electron";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { processSampler } from "../engine/ProcessSampler";
import { bool, noArgs, record, str } from "../ipc/validate";
import type { SettingsStore } from "../settings/settings";

const ZOOM_MIN = 0.25;
const ZOOM_MAX = 5;
/** One step of the mouse wheel with Ctrl held. */
const WHEEL_ZOOM_STEP = 0.1;
const THUMBNAIL_WIDTH = 320;
/** The largest state a sleeping tab keeps: scroll position and form values are kilobytes. */
const MAX_SNAPSHOT_BYTES = 512 * 1024;

/** Per-tab facts that more than one feature needs: what the person set, and what the page reported. */
export class TabFlags {
  readonly pinned = new Set<string>();
  readonly muted = new Set<string>();
  readonly zoom = new Map<string, number>();
  readonly suspensionDisabled = new Set<string>();
  readonly audio = new Map<string, { playing: boolean; everPlayed: boolean }>();
  readonly dirty = new Set<string>();
  /** What a page saved of itself just before its tab was put to sleep, to be put back on waking. */
  readonly snapshots = new Map<string, string>();
  /** Tabs being put to sleep that are waiting for their page to hand over its state; only then is a snapshot accepted. */
  readonly snapshotWaiters = new Map<string, () => void>();

  forget(id: string): void {
    this.snapshotWaiters.delete(id);
    this.snapshots.delete(id);
    this.pinned.delete(id);
    this.muted.delete(id);
    this.zoom.delete(id);
    this.suspensionDisabled.delete(id);
    this.audio.delete(id);
    this.dirty.delete(id);
  }
}

/** `https://host` of a web address, or null. The port is not part of it: a site is one site on any port. */
export function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? `${u.protocol}//${u.hostname}` : null;
  } catch {
    return null;
  }
}

/**
 * Zoom, sound, find-in-page, closed tabs, extra windows and the other per-tab actions the toolbar,
 * the tab menu and the media panel call. Port of the matching commands in src-tauri/src/commands
 * (zoom.rs, media.rs, find.rs, tabs.rs, navigation.rs, browser_window.rs).
 */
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

  // Tabs that go away take their facts with them.
  engine.tabs.on("closed", (id) => {
    flags.forget(id);
    stopAutoReload(id);
  });

  // ---- pinned, muted, audible -------------------------------------------------------------

  engine.commands.register("set_tab_pinned", {
    allow: chromeOnly,
    validate: (raw) => ({ id: str(record(raw).id, 64), pinned: bool(record(raw).pinned) }),
    handler: (a) => void (a.pinned ? flags.pinned.add(a.id) : flags.pinned.delete(a.id)),
  });

  engine.commands.register("set_tab_muted", {
    allow: from,
    validate: (raw) => ({ id: str(record(raw).id, 64), muted: bool(record(raw).muted) }),
    handler: (a) => {
      if (!engine.tabs.get(a.id)) throw new Error(`no tab "${a.id}"`);
      if (a.muted) flags.muted.add(a.id);
      else flags.muted.delete(a.id);
      // Said to the chrome, which draws the strip's mute badge from its own copy.
      toTabWindow(a.id, "tab-muted-changed", { id: a.id, muted: a.muted });
      engine.tabs.webContentsOf(a.id)?.setAudioMuted(a.muted);
    },
  });

  engine.commands.register("list_audible_tabs", {
    allow: from,
    validate: noArgs,
    handler: () => {
      const rows: { id: string; title: string; url: string; playing: boolean; muted: boolean }[] = [];
      for (const windowId of engine.windows.all().map((w) => w.id)) {
        for (const t of engine.tabs.list(windowId)) {
          const wc = engine.tabs.webContentsOf(t.id);
          const a = flags.audio.get(t.id);
          const playing = !!wc && !wc.isDestroyed() && (wc.isCurrentlyAudible() || a?.playing === true);
          // A page that has made a sound stays listed so it can be started again after a pause.
          if (playing || a?.everPlayed) rows.push({ id: t.id, title: t.title, url: t.url, playing, muted: flags.muted.has(t.id) });
        }
      }
      return rows;
    },
  });

  // The page's own report of whether media is playing (from the suspension script).
  engine.scripts.handle("report_tab_audio", (ctx, args) => {
    const playing = args.playing === true;
    const everPlayed = args.everPlayed === true;
    flags.audio.set(ctx.tabId, { playing, everPlayed });
    engine.broadcast("tab-audio-changed", { id: ctx.tabId, playing, everPlayed });
  });
  // Accepted only from the top page and only while the browser itself asked for it: any frame of a
  // page can call this, and a state it forged would later be written into the page's form fields.
  engine.scripts.handle("save_tab_snapshot", (ctx, args, from) => {
    const waiter = flags.snapshotWaiters.get(ctx.tabId);
    if (!waiter || !from.isTop) return;
    if (typeof args.data === "string" && args.data.length <= MAX_SNAPSHOT_BYTES) flags.snapshots.set(ctx.tabId, args.data);
    else flags.snapshots.delete(ctx.tabId);
    waiter();
  });
  engine.scripts.handle("report_tab_dirty", (ctx, args) => void (args.dirty === true ? flags.dirty.add(ctx.tabId) : flags.dirty.delete(ctx.tabId)));

  // ---- zoom ---------------------------------------------------------------------------------

  const clampZoom = (f: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, f));

  /** With "remember zoom per site", a change on a regular tab is kept for the address's site. */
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

  /** The zoom a page should open at: the site's remembered one, the tab's own, or the default. */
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

  const applyZoom = (id: string, factor: number) => {
    const wc = engine.tabs.webContentsOf(id);
    if (wc && !wc.isDestroyed()) wc.setZoomFactor(factor);
    toTabWindow(id, "tab-zoom-changed", { id, factor });
  };

  engine.tabs.on("navigated", (tab, _w, { inPage }) => {
    if (inPage || tab.url.startsWith("browser://")) return;
    const factor = factorForLoad(tab.id, tab.url);
    // Chromium keeps its own zoom per site; ours decides, so a page with no stored zoom opens at 100%.
    const wc = engine.tabs.webContentsOf(tab.id);
    if (wc && !wc.isDestroyed()) wc.setZoomFactor(factor ?? 1);
    if (factor !== undefined) toTabWindow(tab.id, "tab-zoom-changed", { id: tab.id, factor });
  });

  // Ctrl + mouse wheel inside a page.
  engine.tabs.on("created", (info) => {
    const wc = engine.tabs.webContentsOf(info.id);
    wc?.on("zoom-changed", (_e, direction) => {
      const next = clampZoom((flags.zoom.get(info.id) ?? 1) + (direction === "in" ? WHEEL_ZOOM_STEP : -WHEEL_ZOOM_STEP));
      const rounded = Math.round(next * 100) / 100;
      flags.zoom.set(info.id, rounded);
      rememberForSite(info.id, rounded);
      applyZoom(info.id, rounded);
    });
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
      rememberForSite(a.id, a.factor);
      applyZoom(a.id, a.factor);
    },
  });
  engine.commands.register("get_zoom", { allow: from, validate: id64, handler: (a) => flags.zoom.get(a.id) ?? 1 });
  engine.commands.register("reset_zoom", {
    allow: from,
    validate: id64,
    handler: (a) => {
      const factor = settings.get().defaultZoom;
      wcOf(a.id);
      flags.zoom.set(a.id, factor);
      rememberForSite(a.id, factor);
      applyZoom(a.id, factor);
    },
  });

  // ---- find in page (the page script draws the highlights and the count badge) -------------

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

  // ---- reloading and stopping ----------------------------------------------------------------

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

  // A typed address without a scheme tries https first; if that cannot be reached it is tried once as http.
  const httpFallback = new Set<string>();
  engine.commands.register("expect_http_fallback", {
    allow: chromeOnly,
    validate: (raw) => ({ url: str(record(raw).url, 8192) }),
    handler: (a) => void httpFallback.add(a.url),
  });
  engine.tabs.on("created", (info) => {
    engine.tabs.webContentsOf(info.id)?.on("did-fail-load", (_e, _code, _desc, url, isMainFrame) => {
      if (!isMainFrame || !httpFallback.delete(url) || !url.startsWith("https://")) return;
      engine.tabs.navigate(info.id, `http://${url.slice("https://".length)}`);
    });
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

  // ---- closed tabs -----------------------------------------------------------------------------

  engine.commands.register("list_recently_closed", { allow: chromeOnly, validate: noArgs, handler: (_a, ctx) => engine.tabs.recentlyClosed(windowOf(ctx.sender).id) });
  engine.commands.register("reopen_closed_tab", { allow: chromeOnly, validate: noArgs, handler: (_a, ctx) => engine.tabs.reopenClosed(windowOf(ctx.sender).id) });

  // ---- windows ----------------------------------------------------------------------------------

  engine.commands.register("list_window_tabs", {
    allow: chromeOnly,
    validate: noArgs,
    handler: (_a, ctx) => {
      const win = windowOf(ctx.sender);
      return { tabs: engine.tabs.list(win.id), active: engine.tabs.activeOf(win.id) ?? null, startUrl: win.startUrl };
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
      // Beside the window it came from, a little lower and to the right; a maximised one opens smaller.
      const size = source.base.isMaximized() ? { width: Math.round(b.width * 0.75), height: Math.round(b.height * 0.75) } : { width: b.width, height: b.height };
      await engine.createWindow({ incognito: a.incognito, startUrl: a.url, bounds: { x: b.x + 32, y: b.y + 32, ...size } });
    },
  });

  // A tab dragged out of the strip becomes a window of its own, opened where it was dropped.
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
      if (!info) throw new Error("no such tab");
      if (engine.tabs.list(source.id).length <= 1) return; // the only tab: nothing to tear off
      const b = source.base.getBounds();
      await engine.createWindow({
        bounds: { x: a.x - 80, y: a.y - 20, width: b.width, height: b.height },
        // Before the new window's UI starts, so its first question already has the answer.
        beforeLoad: (win) => engine.tabs.moveToWindow(a.id, win.id),
      });
      const next = engine.tabs.activeOf(source.id) ?? null;
      source.send("tab-detached", { id: a.id, next });
    },
  });

  engine.commands.register("save_window_geometry", {
    allow: chromeOnly,
    validate: noArgs,
    handler: (_a, ctx) => {
      const w = windowOf(ctx.sender).base;
      // The restored size, not the maximised one: that is what the next launch should open at.
      const b = w.isMaximized() ? w.getNormalBounds() : w.getBounds();
      settings.update({ windowGeometry: { x: b.x, y: b.y, width: b.width, height: b.height, maximized: w.isMaximized() } });
    },
  });

  // ---- clipboard, thumbnails, memory, process ------------------------------------------------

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
    // Only a tab on screen can be pictured; a hidden one would give a blank frame.
    if (!info || !wc || wc.isDestroyed() || engine.tabs.activeOf(info) !== id) return;
    try {
      const img = (await wc.capturePage()).resize({ width: THUMBNAIL_WIDTH });
      if (img.isEmpty()) return;
      toTabWindow(id, "tab-thumbnail", { id, dataUrl: `data:image/jpeg;base64,${img.toJPEG(70).toString("base64")}` });
    } catch {
      /* the tab closed meanwhile */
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

  // Ends a tab's page process (the task manager's "End process"); the tab shows its crash page.
  engine.commands.register("end_tab_process", { allow: from, validate: id64, handler: (a) => wcOf(a.id).forcefullyCrashRenderer() });
}
