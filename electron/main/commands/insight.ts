import { screen, type WebContents } from "electron";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { summarize } from "../insight/heap";
import { bool, noArgs, record, str } from "../ipc/validate";

/** A method may take this long: a big DOM.getDocument or a response body. */
const CDP_TIMEOUT_MS = 60_000;
const HEAP_TIMEOUT_MS = 600_000;
/** Protocol events arrive in bursts (a page load is hundreds in a few milliseconds) and go out together. */
const FLUSH_DELAY_MS = 16;
const MIN_SIDE = 240;
const MIN_BOTTOM = 120;

export type DockSide = "left" | "right" | "bottom";
export interface InsightDock {
  side: DockSide;
  size: number;
}

/** Where each window's Insight panel is docked; the page leaves room for it (see `insets` in index.ts). */
export class InsightDocks {
  private readonly docks = new Map<string, InsightDock>();
  get(windowId: string): InsightDock | undefined {
    return this.docks.get(windowId);
  }
  set(windowId: string, dock: InsightDock | null): void {
    if (dock) this.docks.set(windowId, dock);
    else this.docks.delete(windowId);
  }
  /** What the panel takes on one side of the window, 0 when it is closed or docked elsewhere. */
  on(windowId: string, side: DockSide): number {
    const d = this.docks.get(windowId);
    return d?.side === side ? d.size : 0;
  }
}

/**
 * The developer tools are a client of the protocol Chrome's own DevTools speak, reached through the
 * tab's debugger. The main process stays a thin pipe: the interface sends methods and names the events it
 * wants, and the protocol's own JSON goes back and forth untouched. Nothing is injected into the page.
 * Only the browser's own interface can reach these commands; a page cannot drive its own inspector.
 * Port of commands/insight.rs.
 */
export function registerInsightCommands(engine: BrowserEngine, docks: InsightDocks): void {
  const wcOf = (id: string): WebContents => {
    const wc = engine.tabs.webContentsOf(id);
    if (!wc || wc.isDestroyed()) throw new Error("tab webview not found");
    return wc;
  };
  const attach = (wc: WebContents) => {
    if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
  };
  const id64 = (raw: unknown) => ({ id: str(record(raw).id, 64) });

  // ---- docking ----------------------------------------------------------------------------------

  engine.commands.register("set_insight_panel_open", {
    allow: ["chrome"],
    validate: (raw) => {
      const r = record(raw);
      const side: DockSide | undefined = r.side === "left" || r.side === "bottom" || r.side === "right" ? r.side : undefined;
      const size = typeof r.size === "number" && Number.isFinite(r.size) ? r.size : undefined;
      return { open: bool(r.open), side, size };
    },
    handler: (a, ctx) => {
      const win = engine.windowOf(ctx.sender);
      if (!win) throw new Error("no browser window for this caller");
      docks.set(win.id, a.open ? { side: a.side ?? "right", size: Math.min(4000, Math.max(160, a.size ?? 440)) } : null);
      engine.relayout();
    },
  });

  // ---- the protocol bridge ----------------------------------------------------------------------

  const withTimeout = <T>(p: Promise<T>, ms: number, what: string): Promise<T> =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`${what}: the page did not answer in time`)), ms);
      p.then(resolve, reject).finally(() => clearTimeout(t));
    });

  const send = (id: string, method: string, params: object, timeout = CDP_TIMEOUT_MS): Promise<unknown> => {
    const wc = wcOf(id);
    attach(wc);
    return withTimeout(wc.debugger.sendCommand(method, params), timeout, method);
  };

  engine.commands.register("cdp_send", {
    allow: ["chrome"],
    validate: (raw) => {
      const r = record(raw);
      const params = r.params === null || r.params === undefined ? {} : record(r.params);
      return { id: str(r.id, 64), method: str(r.method, 200), params };
    },
    handler: (a) => send(a.id, a.method, a.params),
  });

  // Events forwarded to the interface, per tab: the names it asked for, and the bursts waiting to go.
  const listeners = new Map<string, { wc: WebContents; handler: (e: unknown, method: string, params: unknown) => void }>();
  const queue = new Map<string, { method: string; params: unknown }[]>();

  const forget = (id: string) => {
    const l = listeners.get(id);
    if (l && !l.wc.isDestroyed()) l.wc.debugger.removeListener("message", l.handler);
    listeners.delete(id);
    queue.delete(id);
  };
  engine.tabs.on("closed", forget);

  engine.commands.register("cdp_listen", {
    allow: ["chrome"],
    validate: (raw) => {
      const events = record(raw).events;
      if (!Array.isArray(events) || events.length > 200 || events.some((e) => typeof e !== "string")) throw new Error("expected event names");
      return { id: str(record(raw).id, 64), events: new Set(events as string[]) };
    },
    handler: (a) => {
      const wc = wcOf(a.id);
      attach(wc);
      forget(a.id); // replaces whatever this tab was forwarding before
      const handler = (_e: unknown, method: string, params: unknown) => {
        if (!a.events.has(method)) return;
        let pending = queue.get(a.id);
        const first = !pending;
        if (!pending) queue.set(a.id, (pending = []));
        pending.push({ method, params });
        if (first) {
          setTimeout(() => {
            const events = queue.get(a.id) ?? [];
            queue.delete(a.id);
            const windowId = engine.tabs.windowIdOf(a.id);
            if (events.length > 0 && windowId) engine.windows.get(windowId)?.send("cdp-events", { id: a.id, events });
          }, FLUSH_DELAY_MS).unref();
        }
      };
      wc.debugger.on("message", handler);
      listeners.set(a.id, { wc, handler });
    },
  });
  engine.commands.register("cdp_unlisten", { allow: ["chrome"], validate: id64, handler: (a) => forget(a.id) });

  // A heap snapshot is gathered and digested here: it is far too big to cross to the interface.
  engine.commands.register("insight_heap_snapshot", {
    allow: ["chrome"],
    validate: id64,
    handler: async (a) => {
      const wc = wcOf(a.id);
      attach(wc);
      let json = "";
      const collect = (_e: unknown, method: string, params: { chunk?: string }) => {
        if (method === "HeapProfiler.addHeapSnapshotChunk" && typeof params.chunk === "string") json += params.chunk;
      };
      wc.debugger.on("message", collect);
      try {
        await send(a.id, "HeapProfiler.enable", {});
        // The chunks arrive as events ahead of the method's own answer, so the buffer is complete when this returns.
        await send(a.id, "HeapProfiler.takeHeapSnapshot", { reportProgress: false }, HEAP_TIMEOUT_MS);
      } finally {
        if (!wc.isDestroyed()) wc.debugger.removeListener("message", collect);
      }
      return summarize(json);
    },
  });

  // The engine's own DevTools, in a window of their own.
  engine.commands.register("insight_open_devtools", {
    allow: ["chrome"],
    validate: id64,
    handler: (a) => wcOf(a.id).openDevTools({ mode: "detach" }),
  });

  // ---- resizing the docked panel ----------------------------------------------------------------

  let resizing = false;
  /**
   * Follows the pointer until the button is let go. Followed from here, not from pointer events in the
   * interface: the panel's edge borders the page, a separate native view, and the moment the pointer
   * crosses onto it the interface hears nothing more. The cursor position has no such boundary; the end of
   * the drag is the button release, which either view reports.
   */
  engine.commands.register("insight_start_resize", {
    allow: ["chrome"],
    validate: noArgs,
    handler: (_a, ctx) => {
      const win = engine.windowOf(ctx.sender);
      const dock = win && docks.get(win.id);
      if (!win || !dock || resizing) return;
      resizing = true;
      const views: WebContents[] = [win.chrome.webContents];
      const activeTab = engine.tabs.activeOf(win.id);
      const tabWc = activeTab ? engine.tabs.webContentsOf(activeTab) : undefined;
      if (tabWc) views.push(tabWc);
      let last = NaN;

      const finish = () => {
        clearInterval(timer);
        clearTimeout(giveUp);
        for (const v of views) if (!v.isDestroyed()) v.removeListener("before-mouse-event", onMouse);
        resizing = false;
        if (!Number.isNaN(last)) win.send("insight-dock-resize-end", last);
      };
      const onMouse = (_e: unknown, mouse: { type: string }) => {
        if (mouse.type === "mouseUp") finish();
      };
      for (const v of views) v.on("before-mouse-event", onMouse);

      const step = () => {
        if (win.base.isDestroyed()) return finish();
        const cur = docks.get(win.id);
        if (!cur) return finish();
        const p = screen.getCursorScreenPoint();
        const b = win.base.getContentBounds();
        const [x, y] = [p.x - b.x, p.y - b.y];
        const sidebar = engine.insets(win).left - docks.on(win.id, "left");
        const top = engine.insets(win).top;
        const [wanted, min, max] =
          cur.side === "right" ? [b.width - x, MIN_SIDE, b.width * 0.8]
          : cur.side === "left" ? [x - sidebar, MIN_SIDE, b.width * 0.8]
          : [b.height - y, MIN_BOTTOM, (b.height - top) * 0.85];
        const size = Math.round(Math.min(Math.max(max, min), Math.max(min, wanted)));
        if (Number.isNaN(last) || Math.abs(size - last) >= 1) {
          last = size;
          docks.set(win.id, { ...cur, size });
          engine.relayout();
          win.send("insight-dock-resized", size);
        }
      };
      const timer = setInterval(step, 16);
      // A release the views never saw (the pointer left the window) must not leave the drag running.
      const giveUp = setTimeout(finish, 30_000);
    },
  });
}
