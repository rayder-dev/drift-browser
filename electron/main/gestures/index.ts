import type { BrowserEngine } from "../engine/BrowserEngine";
import type { DriftWindow } from "../engine/WindowManager";
import { INJECTED } from "../injected";
import type { SettingsStore } from "../settings/settings";

export function installTouchpadGestures(engine: BrowserEngine, settings: SettingsStore): void {
  engine.scripts.provide("swipe-nav", () => INJECTED.swipeNav);

  const step = (tab: string, direction: "back" | "forward"): void => {
    if (!settings.get().touchpadGestures) return;
    if (direction === "back") engine.tabs.goBack(tab);
    else engine.tabs.goForward(tab);
  };
  const go = (windowId: string, direction: "back" | "forward"): void => {
    const tab = engine.tabs.activeOf(windowId);
    if (tab) step(tab, direction);
  };

  engine.scripts.handle("swipe_navigate", (ctx, args, from) => {
    if (!from.isTop || !engine.tabs.get(ctx.tabId)) return;
    if (args.direction === "back" || args.direction === "forward") step(ctx.tabId, args.direction);
  });

  const watch = (win: DriftWindow): void => {
    win.base.on("app-command", (e, command) => {
      if (command !== "browser-backward" && command !== "browser-forward") return;
      if (!settings.get().touchpadGestures) return;
      e.preventDefault();
      go(win.id, command === "browser-backward" ? "back" : "forward");
    });
    win.base.on("swipe" as never, ((_e: unknown, direction: string) => {
      if (direction === "left") go(win.id, "back");
      else if (direction === "right") go(win.id, "forward");
    }) as never);
  };
  engine.windows.onAdded(watch);
  for (const win of engine.windows.all()) watch(win);
}
