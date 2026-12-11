import { screen } from "electron";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { noArgs, record, str } from "../ipc/validate";
import { parseLaunch } from "../launch/launch";
import { mark } from "../startupTiming";

const EVENT_NAME = /^[a-z0-9:_-]{1,64}$/;
const LABEL = /^(main|win-\d+|tab-[A-Za-z0-9-]+)$/;

function launchUrlFrom(argv: string[]): string | null {
  const target = parseLaunch(argv);
  return target?.kind === "page" ? target.url : null;
}

export function registerWindowCommands(engine: BrowserEngine): { ready(): boolean; wait(url: string): void } {
  const chromeOnly = ["chrome"] as const;
  const everywhere = ["chrome", "overlay", "internal"] as const;
  const windowOf = (sender: Electron.WebContents) => {
    const win = engine.windowOf(sender);
    if (!win) throw new Error("no browser window for this caller");
    return win;
  };

  engine.commands.register("chrome_ready", {
    allow: chromeOnly,
    validate: noArgs,
    handler: (_a, ctx) => {
      mark("UI drew itself, window shown");
      windowOf(ctx.sender).reveal();
    },
  });

  engine.commands.register("window_is_maximized", { allow: everywhere, validate: noArgs, handler: (_a, ctx) => windowOf(ctx.sender).base.isMaximized() });

  engine.commands.register("window_inner_position", {
    allow: everywhere,
    validate: noArgs,
    handler: (_a, ctx) => {
      const p = windowOf(ctx.sender).base.getContentBounds();
      if (process.platform === "win32" || process.platform === "linux") {
        const physical = screen.dipToScreenPoint({ x: p.x, y: p.y });
        return { x: Math.round(physical.x), y: Math.round(physical.y) };
      }
      const f = screen.getDisplayNearestPoint({ x: p.x, y: p.y }).scaleFactor;
      return { x: Math.round(p.x * f), y: Math.round(p.y * f) };
    },
  });

  engine.commands.register("window_toggle_maximize", {
    allow: chromeOnly,
    validate: noArgs,
    handler: (_a, ctx) => {
      const w = windowOf(ctx.sender).base;
      if (w.isMaximized()) w.unmaximize();
      else w.maximize();
    },
  });

  engine.commands.register("window_close", { allow: chromeOnly, validate: noArgs, handler: (_a, ctx) => windowOf(ctx.sender).base.close() });
  engine.commands.register("window_close_ack", { allow: chromeOnly, validate: noArgs, handler: (_a, ctx) => windowOf(ctx.sender).acknowledgeClose() });
  engine.commands.register("window_destroy", { allow: chromeOnly, validate: noArgs, handler: (_a, ctx) => windowOf(ctx.sender).destroy() });

  engine.commands.register("cursor_position", {
    allow: ["chrome", "overlay"],
    validate: noArgs,
    handler: () => {
      const p = screen.getCursorScreenPoint();
      if (process.platform === "win32" || process.platform === "linux") {
        const physical = screen.dipToScreenPoint(p);
        return { x: Math.round(physical.x), y: Math.round(physical.y) };
      }
      const f = screen.getDisplayNearestPoint(p).scaleFactor;
      return { x: Math.round(p.x * f), y: Math.round(p.y * f) };
    },
  });

  engine.commands.register("webview_set_focus", { allow: everywhere, validate: noArgs, handler: (_a, ctx) => ctx.sender.focus() });
  engine.commands.register("focus_page", {
    allow: ["chrome", "internal"],
    validate: noArgs,
    handler: (_a, ctx) => {
      const win = windowOf(ctx.sender);
      const id = engine.tabs.activeOf(win.id);
      const page = id ? engine.tabs.webContentsOf(id) : undefined;
      if (page && !page.isDestroyed()) page.focus();
    },
  });

  engine.commands.register("emit_event", {
    allow: everywhere,
    validate: (raw) => ({ event: str(record(raw).event, 64), payload: record(raw).payload ?? null }),
    handler: (a) => {
      if (!EVENT_NAME.test(a.event)) throw new Error("bad event name");
      engine.broadcast(a.event, a.payload);
    },
  });

  engine.commands.register("emit_event_to", {
    allow: everywhere,
    validate: (raw) => ({ target: str(record(raw).target, 80), event: str(record(raw).event, 64), payload: record(raw).payload ?? null }),
    handler: (a) => {
      if (!EVENT_NAME.test(a.event) || !LABEL.test(a.target)) throw new Error("bad event or target");
      engine.emitTo(a.target, a.event, a.payload);
    },
  });

  const first = launchUrlFrom(process.argv);
  const waiting: string[] = first ? [first] : [];
  let taken = false;
  engine.commands.register("take_launch_url", {
    allow: chromeOnly,
    validate: noArgs,
    handler: (_a, ctx) => {
      taken = true;
      const [url, ...rest] = waiting.splice(0);
      if (rest.length > 0) {
        const win = windowOf(ctx.sender);
        setImmediate(() => rest.forEach((u) => win.send("open-new-tab", { url: u })));
      }
      return url ?? null;
    },
  });
  return {
    ready: () => taken,
    wait: (url: string) => void waiting.push(url),
  };
}
