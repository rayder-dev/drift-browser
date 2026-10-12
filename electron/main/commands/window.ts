import { screen } from "electron";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { noArgs, record, str } from "../ipc/validate";
import { parseLaunch } from "../launch/launch";

const EVENT_NAME = /^[a-z0-9:_-]{1,64}$/;
const LABEL = /^(main|win-\d+|tab-[A-Za-z0-9-]+)$/;

/** The web address the browser was started with (`drift https://…`), handed over once to the first window. */
function launchUrlFrom(argv: string[]): string | null {
  const target = parseLaunch(argv);
  return target?.kind === "page" ? target.url : null;
}

/** Window and page-to-page commands the UI uses from its first moments. */
export function registerWindowCommands(engine: BrowserEngine): void {
  const chromeOnly = ["chrome"] as const;
  const everywhere = ["chrome", "overlay", "internal"] as const;
  const windowOf = (sender: Electron.WebContents) => {
    const win = engine.windowOf(sender);
    if (!win) throw new Error("no browser window for this caller");
    return win;
  };

  // The UI has drawn itself: show the window (it was created hidden).
  engine.commands.register("chrome_ready", { allow: chromeOnly, validate: noArgs, handler: (_a, ctx) => windowOf(ctx.sender).reveal() });

  engine.commands.register("window_is_maximized", { allow: everywhere, validate: noArgs, handler: (_a, ctx) => windowOf(ctx.sender).base.isMaximized() });

  engine.commands.register("window_inner_position", {
    allow: everywhere,
    validate: noArgs,
    handler: (_a, ctx) => {
      const { x, y } = windowOf(ctx.sender).base.getContentBounds();
      return { x, y };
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

  // `close` asks the page first (it saves the open tabs); `destroy` closes for good.
  engine.commands.register("window_close", { allow: chromeOnly, validate: noArgs, handler: (_a, ctx) => windowOf(ctx.sender).base.close() });
  engine.commands.register("window_destroy", { allow: chromeOnly, validate: noArgs, handler: (_a, ctx) => windowOf(ctx.sender).destroy() });

  engine.commands.register("cursor_position", {
    allow: ["chrome", "overlay"],
    validate: noArgs,
    handler: () => {
      const p = screen.getCursorScreenPoint();
      const f = screen.getPrimaryDisplay().scaleFactor;
      // Physical pixels, as the UI's maths (together with the window position) expects.
      return { x: Math.round(p.x * f), y: Math.round(p.y * f) };
    },
  });

  engine.commands.register("webview_set_focus", { allow: everywhere, validate: noArgs, handler: (_a, ctx) => ctx.sender.focus() });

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

  let launchUrl: string | null = launchUrlFrom(process.argv);
  engine.commands.register("take_launch_url", {
    allow: chromeOnly,
    validate: noArgs,
    handler: () => {
      const url = launchUrl;
      launchUrl = null;
      return url;
    },
  });
}
