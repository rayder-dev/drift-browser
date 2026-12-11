import type { WebContents } from "electron";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { noArgs, optBool, optStr, record, str } from "../ipc/validate";

export function registerTabCommands(engine: BrowserEngine, settings: () => { closeWindowOnLastTab: boolean }): void {
  const windowOf = (sender: WebContents) => {
    const win = engine.windows.ofChrome(sender);
    if (!win) throw new Error("no browser window for this caller");
    return win;
  };

  const isMine = (tabId: string, sender: WebContents): boolean => {
    const owner = engine.tabs.windowIdOf(tabId);
    return owner === undefined || owner === windowOf(sender).id;
  };

  engine.commands.register("create_tab", {
    allow: ["chrome"],
    validate: (raw) => {
      const r = raw === undefined || raw === null ? {} : record(raw);
      return { url: optStr(r.url), incognito: optBool(r.incognito), background: optBool(r.background) };
    },
    handler: (a, ctx) => engine.tabs.create({ windowId: windowOf(ctx.sender).id, ...a }),
  });

  engine.commands.register("switch_tab", {
    allow: ["chrome"],
    validate: (raw) => ({ id: str(record(raw).id, 64) }),
    handler: (a, ctx) => {
      if (isMine(a.id, ctx.sender)) engine.tabs.activate(a.id);
    },
  });

  engine.commands.register("close_tab", {
    allow: ["chrome"],
    validate: (raw) => {
      const r = record(raw);
      return { id: str(r.id, 64), next: optStr(r.next, 64) };
    },
    handler: (a, ctx) => {
      const windowId = engine.tabs.windowIdOf(a.id);
      const win = windowId ? engine.windows.get(windowId) : undefined;
      if (!windowId || !win || !isMine(a.id, ctx.sender)) {
        return { next: null, remaining: engine.tabs.list(windowOf(ctx.sender).id).length, closingWindow: false };
      }
      const before = engine.tabs.list(windowId).map((t) => t.id);
      const position = before.indexOf(a.id);
      const wasActive = engine.tabs.activeOf(windowId) === a.id;
      const left = before.filter((id) => id !== a.id);
      const neighbour = (a.next && left.includes(a.next) ? a.next : undefined) ?? left[position] ?? left[position - 1] ?? left.at(-1);
      engine.tabs.close(a.id, neighbour);
      const remaining = engine.tabs.list(windowId).length;
      if (remaining === 0) {
        const closing = win.label !== "main" || (settings().closeWindowOnLastTab && engine.windows.all().length <= 1);
        if (closing) {
          if (win.label !== "main") win.destroy();
          else win.base.close();
        }
        return { next: null, remaining, closingWindow: closing };
      }
      const front = wasActive ? engine.tabs.activeOf(windowId) : undefined;
      return { next: front ? (engine.tabs.get(front) ?? null) : null, remaining, closingWindow: false };
    },
  });

  engine.commands.register("navigate_to", {
    allow: ["chrome"],
    validate: (raw) => {
      const r = record(raw);
      return { id: str(r.id, 64), url: str(r.url, 8192) };
    },
    handler: (a, ctx) => {
      if (isMine(a.id, ctx.sender)) engine.tabs.navigate(a.id, a.url);
    },
  });

  for (const [name, run] of [
    ["go_back", (id: string) => engine.tabs.goBack(id)],
    ["go_forward", (id: string) => engine.tabs.goForward(id)],
    ["reload", (id: string) => engine.tabs.reload(id)],
  ] as const) {
    engine.commands.register(name, {
      allow: ["chrome"],
      validate: (raw) => ({ id: str(record(raw).id, 64) }),
      handler: (a, ctx) => {
        if (isMine(a.id, ctx.sender)) run(a.id);
      },
    });
  }

  engine.commands.register("minimize_window", {
    allow: ["chrome"],
    validate: noArgs,
    handler: (_a, ctx) => windowOf(ctx.sender).genie.minimize(),
  });
}
