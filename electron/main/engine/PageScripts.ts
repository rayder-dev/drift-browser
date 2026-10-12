import type { WebContents } from "electron";

/** Who a script is running for: the tab, whether it is private, and the window it sits in. */
export interface PageContext {
  tabId: string;
  incognito: boolean;
  windowId: string;
}

/** A question a page asks with a JavaScript dialog. */
export interface PageDialog {
  kind: "alert" | "confirm" | "prompt" | "beforeunload";
  message: string;
  defaultText: string;
  url: string;
}

/** Returns the source to run in a page, or null when the feature is off for it. */
export type ScriptProvider = (ctx: PageContext) => string | null;

/** What a page asked of the browser (`invoke("plugin:page-bridge|report_tab_audio", {...})`). */
export type BridgeHandler = (ctx: PageContext, args: Record<string, unknown>, from: PageCaller) => unknown | Promise<unknown>;

/** The frame that made a bridge call. `evaluate` runs code in that frame, outside the page's Content-Security-Policy. */
export interface PageCaller {
  isTop: boolean;
  evaluate(expression: string): Promise<void>;
}

/**
 * Runs first in every document and frame of a tab. It gives the page scripts the one call they
 * need, `window.__TAURI__.core.invoke(command, args)` (the name the scripts were written
 * against), and answers it through a CDP binding so a script can wait for a reply.
 * The binding and the reply hook are captured here and taken off `window`, so ordinary page
 * code cannot reach the raw channel.
 */
const PRELUDE = `(function () {
  if (window.__driftBridgeReady) return;
  var send = window.__driftReport;
  try { delete window.__driftReport; } catch (e) {}
  var pending = {};
  var next = 1;
  var invoke = function (cmd, args) {
    return new Promise(function (resolve, reject) {
      var id = next++;
      pending[id] = { resolve: resolve, reject: reject };
      try {
        send(JSON.stringify({ id: id, cmd: String(cmd).replace("plugin:page-bridge|", ""), args: args || {}, isTop: window === window.top }));
      } catch (e) { delete pending[id]; resolve(undefined); }
    });
  };
  Object.defineProperty(window, "__driftReply", {
    value: function (id, ok, value) {
      var p = pending[id];
      if (!p) return;
      delete pending[id];
      if (ok) p.resolve(value); else p.reject(value);
    },
    enumerable: false,
  });
  Object.defineProperty(window, "__driftBridgeReady", { value: true, enumerable: false });
  // Electron does not support prompt(): it throws, which breaks the page. A refusal (null, as if the
  // person cancelled) lets the page carry on. alert() and confirm() are taken over by the browser.
  try {
    Object.defineProperty(window, "prompt", { value: function prompt() { return null; }, writable: true, configurable: true });
  } catch (e) {}
  var tauri = { core: { invoke: invoke } };
  Object.defineProperty(window, "__TAURI__", { value: tauri, enumerable: false, configurable: true });
  Object.defineProperty(window, "__TAURI_INTERNALS__", { value: { invoke: invoke }, enumerable: false, configurable: true });
})();`;

/**
 * Page scripts for tabs: every feature that has to run inside a web page (find, media control,
 * ad skipping, picture-in-picture…) registers a provider; they are all installed on a tab before
 * it loads anything, in every frame, through the DevTools protocol. Port of the
 * `initialization_script` list in src-tauri/src/commands/tabs.rs.
 */
export class PageScripts {
  private readonly providers: { name: string; provide: ScriptProvider }[] = [];
  private readonly handlers = new Map<string, BridgeHandler>();
  private dialogHandler: ((ctx: PageContext, dialog: PageDialog, answer: (accept: boolean, text?: string) => void) => void) | null = null;

  /**
   * Takes over alert, confirm, prompt and the leave-page question, so the browser can show them
   * itself. The page stays blocked until `answer` is called.
   */
  onDialog(handler: NonNullable<PageScripts["dialogHandler"]>): void {
    this.dialogHandler = handler;
  }

  /** Adds a script. Providers run in the order they were added. */
  provide(name: string, provide: ScriptProvider): void {
    this.providers.push({ name, provide });
  }

  /** Answers a command pages send through the bridge. */
  handle(command: string, handler: BridgeHandler): void {
    if (this.handlers.has(command)) throw new Error(`duplicate page command: ${command}`);
    this.handlers.set(command, handler);
  }

  /** Installs the scripts on `wc`. Resolves once they will run on the next document it loads. */
  async install(wc: WebContents, ctx: PageContext): Promise<void> {
    const dbg = wc.debugger;
    if (!dbg.isAttached()) dbg.attach("1.3");
    dbg.on("message", (_e, method, params: { name?: string; payload?: string; executionContextId?: number; type?: string; message?: string; defaultPrompt?: string; url?: string }) => {
      if (method === "Runtime.bindingCalled" && params.name === "__driftReport") void this.answer(wc, ctx, params);
      if (method === "Page.javascriptDialogOpening" && this.dialogHandler) {
        const dialog: PageDialog = {
          kind: params.type === "confirm" || params.type === "prompt" || params.type === "beforeunload" ? params.type : "alert",
          message: params.message ?? "",
          defaultText: params.defaultPrompt ?? "",
          url: params.url ?? "",
        };
        this.dialogHandler(ctx, dialog, (accept, text) => {
          if (wc.isDestroyed() || !wc.debugger.isAttached()) return;
          void wc.debugger.sendCommand("Page.handleJavaScriptDialog", { accept, promptText: text }).catch(() => undefined);
        });
      }
    });
    await dbg.sendCommand("Runtime.enable");
    await dbg.sendCommand("Runtime.addBinding", { name: "__driftReport" });
    await dbg.sendCommand("Page.enable");
    const sources = this.providers.flatMap((p) => {
      const source = p.provide(ctx);
      return source ? [`/* ${p.name} */\n${source}`] : [];
    });
    await dbg.sendCommand("Page.addScriptToEvaluateOnNewDocument", { source: [PRELUDE, ...sources].join("\n;\n") });
  }

  private async answer(wc: WebContents, ctx: PageContext, params: { payload?: string; executionContextId?: number }): Promise<void> {
    let call: { id: number; cmd: string; args: Record<string, unknown>; isTop: boolean };
    try {
      call = JSON.parse(params.payload ?? "");
    } catch {
      return;
    }
    if (typeof call.id !== "number" || typeof call.cmd !== "string") return;
    let ok = true;
    let value: unknown;
    try {
      const handler = this.handlers.get(call.cmd);
      const caller: PageCaller = {
        isTop: call.isTop === true,
        evaluate: async (expression) => {
          if (wc.isDestroyed() || !wc.debugger.isAttached()) return;
          await wc.debugger.sendCommand("Runtime.evaluate", { expression, contextId: params.executionContextId }).catch(() => undefined);
        },
      };
      value = handler ? await handler(ctx, call.args && typeof call.args === "object" ? call.args : {}, caller) : undefined;
    } catch (e) {
      ok = false;
      value = String((e as Error).message ?? e);
    }
    if (wc.isDestroyed() || !wc.debugger.isAttached()) return;
    const expression = `window.__driftReply && window.__driftReply(${call.id}, ${ok}, ${JSON.stringify(value ?? null)})`;
    try {
      await wc.debugger.sendCommand("Runtime.evaluate", { expression, contextId: params.executionContextId });
    } catch {
      /* the page went away before the reply */
    }
  }
}
