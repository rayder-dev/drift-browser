import type { BrowserEngine } from "../engine/BrowserEngine";
import { bool, noArgs, record, str } from "../ipc/validate";

function num(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`expected a number for ${what}`);
  return v;
}

/** show_overlay, resize_overlay, hide_overlay, set_webview_visible: the floating layer over the page. */
export function registerOverlayCommands(engine: BrowserEngine): void {
  const from = ["chrome", "overlay"] as const;
  const windowOf = (sender: Electron.WebContents) => {
    const win = engine.windowOf(sender);
    if (!win) throw new Error("no browser window for this caller");
    return win;
  };

  engine.commands.register("show_overlay", {
    allow: from,
    validate: (raw) => {
      const r = record(raw);
      return {
        kind: str(r.kind, 64),
        left: num(r.left, "left"),
        top: num(r.top, "top"),
        width: num(r.width, "width"),
        height: num(r.height, "height"),
        payload: r.payload ?? null,
      };
    },
    handler: (a, ctx) => engine.overlays.show(windowOf(ctx.sender), a.kind, a, a.payload),
  });

  engine.commands.register("resize_overlay", {
    allow: from,
    validate: (raw) => {
      const r = record(raw);
      return {
        width: num(r.width, "width"),
        height: num(r.height, "height"),
        growLeft: r.growLeft === undefined || r.growLeft === null ? undefined : bool(r.growLeft),
        top: r.top === undefined || r.top === null ? undefined : num(r.top, "top"),
      };
    },
    handler: (a, ctx) => engine.overlays.resize(windowOf(ctx.sender), a),
  });

  engine.commands.register("hide_overlay", { allow: from, validate: noArgs, handler: (_a, ctx) => engine.overlays.hide(windowOf(ctx.sender)) });

  engine.commands.register("set_webview_visible", {
    allow: ["chrome"],
    validate: (raw) => ({ id: str(record(raw).id, 64), visible: bool(record(raw).visible) }),
    handler: (a) => engine.tabs.setVisible(a.id, a.visible),
  });
}
