import type { BrowserEngine } from "../engine/BrowserEngine";
import { bool, noArgs, record, str } from "../ipc/validate";

function num(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`expected a number for ${what}`);
  return v;
}

export function registerOverlayCommands(engine: BrowserEngine): void {
  const from = ["chrome", "overlay"] as const;
  const windowOf = (sender: Electron.WebContents) => {
    const win = engine.windowOf(sender);
    if (!win) throw new Error(`no browser window for this caller (${engine.labelOf(sender)})`);
    return win;
  };

  engine.commands.register("set_corner_color", {
    allow: ["chrome"],
    validate: (raw) => ({ color: str(record(raw).color, 64) }),
    handler: (a, ctx) => windowOf(ctx.sender).refreshCornerColor(a.color),
  });

  engine.commands.register("set_rail_expanded", {
    allow: ["chrome"],
    validate: (raw) => ({ expanded: bool(record(raw).expanded) }),
    handler: (a, ctx) => windowOf(ctx.sender).setRailExpanded(a.expanded),
  });

  engine.commands.register("set_chrome_raised", {
    allow: ["chrome"],
    validate: (raw) => ({ raised: bool(record(raw).raised) }),
    handler: (a, ctx) => windowOf(ctx.sender).setChromeRaised(a.raised),
  });

  engine.commands.register("set_bookmarks_bar_shown", {
    allow: ["chrome"],
    validate: (raw) => ({ shown: bool(record(raw).shown) }),
    handler: (a, ctx) => windowOf(ctx.sender).setBarShown(a.shown),
  });

  engine.commands.register("overlay_ready", {
    allow: ["overlay"],
    validate: noArgs,
    handler: (_a, ctx) => engine.overlays.markReady(windowOf(ctx.sender)),
  });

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

  engine.commands.register("hide_overlay_if", {
    allow: from,
    validate: (raw) => ({ kind: str(record(raw).kind, 64) }),
    handler: (a, ctx) => {
      const win = windowOf(ctx.sender);
      if (win.overlayKind === a.kind) engine.overlays.hide(win);
    },
  });
  engine.commands.register("hide_overlay", {
    allow: from,
    validate: noArgs,
    handler: (_a, ctx) => {
      const win = engine.windowOf(ctx.sender);
      if (win) engine.overlays.hide(win);
    },
  });

  const lastSeq = new WeakMap<Electron.WebContents, number>();
  const watched = new WeakSet<Electron.WebContents>();
  engine.commands.register("set_content_overlay", {
    allow: ["chrome"],
    validate: (raw) => {
      const r = record(raw);
      return { id: str(r.id, 64), seq: num(r.seq, "seq"), extraTop: num(r.extraTop, "extraTop") };
    },
    handler: (a, ctx) => {
      const windowId = engine.tabs.windowIdOf(a.id);
      const win = windowId ? engine.windows.get(windowId) : undefined;
      if (!windowId || !win) return;
      const page = ctx.sender;
      if (!watched.has(page)) {
        watched.add(page);
        page.on("did-navigate", () => {
          lastSeq.delete(page);
          engine.windowOf(page)?.setContentPush(0);
        });
      }
      if (a.seq < (lastSeq.get(page) ?? 0)) return;
      lastSeq.set(page, a.seq);
      win.setContentPush(a.extraTop);
    },
  });

  engine.commands.register("set_webview_visible", {
    allow: ["chrome"],
    validate: (raw) => ({ id: str(record(raw).id, 64), visible: bool(record(raw).visible) }),
    handler: (a) => engine.tabs.setVisible(a.id, a.visible),
  });
}
