import type { WebContents } from "electron";
import { randomBytes } from "node:crypto";

export interface PageContext {
  tabId: string;
  incognito: boolean;
  windowId: string;
}

export interface PageDialog {
  kind: "alert" | "confirm" | "prompt" | "beforeunload";
  message: string;
  defaultText: string;
  url: string;
}

export type ScriptProvider = (ctx: PageContext) => string | null;

export type BridgeHandler = (ctx: PageContext, args: Record<string, unknown>, from: PageCaller) => unknown | Promise<unknown>;

export interface PageCaller {
  isTop: boolean;
  evaluate(expression: string): Promise<void>;
}

export const prelude = (secret: string): string => `(function () {
  if (window.__driftBridgeReady) return;
  var secret = ${JSON.stringify(secret)};
  var send = window.__driftReport;
  try { delete window.__driftReport; } catch (e) {}
  var pending = {};
  var next = 1;
  // Taken now, before any script of the page runs: a frame of another site that replaced JSON.stringify (or put a toJSON
  // on Object.prototype) could otherwise rewrite the message and claim to be the top frame.
  var stringify = JSON.stringify;
  var toText = String;
  var replaceIn = String.prototype.replace;
  // Also taken now. A page can put a toJSON on Object.prototype (or Array.prototype) and so be called, with the object
  // being written as its "this", by every JSON.stringify that does not own one: a content script's call carries a key
  // that must stay with it. The arguments are copied into objects with no prototype first, where there is nothing for
  // such a hook to be found on, before they are written.
  var keysOf = Object.keys;
  var makeBare = Object.create;
  var setProto = Object.setPrototypeOf;
  var getProto = Object.getPrototypeOf;
  var isArr = Array.isArray;
  var objectProto = Object.prototype;
  var bare = function (v, depth) {
    if (v === null || typeof v !== "object" || depth > 64) return v;
    if (isArr(v)) {
      var a = [];
      setProto(a, null);
      for (var i = 0; i < v.length; i++) a[i] = bare(v[i], depth + 1);
      return a;
    }
    var proto = getProto(v);
    // Plain data only: a Date, a Map or a class instance has its own way of being written.
    if (proto !== objectProto && proto !== null) return v;
    var o = makeBare(null);
    var ks = keysOf(v);
    for (var j = 0; j < ks.length; j++) o[ks[j]] = bare(v[ks[j]], depth + 1);
    return o;
  };
  var invoke = function (cmd, args) {
    return new Promise(function (resolve, reject) {
      var id = next++;
      pending[id] = { resolve: resolve, reject: reject };
      try {
        // Built by hand: the numbers and the frame's own position are written here, and only the command and the
        // arguments are the page's, each a complete JSON value that cannot reach out of its place.
        var body = stringify(bare(args || {}, 0));
        send('{"id":' + id + ',"isTop":' + (window === window.top ? 'true' : 'false') + ',"cmd":' + stringify(replaceIn.call(toText(cmd), "plugin:page-bridge|", "")) + ',"args":' + (body === undefined ? '{}' : body) + '}');
      } catch (e) { delete pending[id]; resolve(undefined); }
    });
  };
  Object.defineProperty(window, "__driftReply", {
    value: function (id, ok, value, key) {
      if (key !== secret) return;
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
  // Frozen, and not to be redefined: a page that could replace or wrap invoke would see the key a plugin's content
  // script sends with its messages (it is called through here), and could then speak for that script.
  var bridge = Object.freeze({ core: Object.freeze({ invoke: invoke }) });
  Object.defineProperty(window, "__DRIFT__", { value: bridge, enumerable: false, configurable: false, writable: false });
})();`;

const MAX_CALL_CHARS = 8_000_000;

export class PageScripts {
  private readonly providers: { name: string; provide: ScriptProvider }[] = [];
  private readonly handlers = new Map<string, BridgeHandler>();
  private readonly installed = new Map<WebContents, { ctx: PageContext; identifier: string | null; secret: string }>();
  private dialogHandler: ((ctx: PageContext, dialog: PageDialog, answer: (accept: boolean, text?: string) => void) => void) | null = null;

  onDialog(handler: NonNullable<PageScripts["dialogHandler"]>): void {
    this.dialogHandler = handler;
  }

  provide(name: string, provide: ScriptProvider): void {
    this.providers.push({ name, provide });
  }

  handle(command: string, handler: BridgeHandler): void {
    if (this.handlers.has(command)) throw new Error(`duplicate page command: ${command}`);
    this.handlers.set(command, handler);
  }

  async install(wc: WebContents, ctx: PageContext): Promise<void> {
    const dbg = wc.debugger;
    if (!dbg.isAttached()) dbg.attach("1.3");
    const secret = randomBytes(16).toString("hex");
    const frameOfContext = new Map<number, string>();
    let topFrame: string | null = null;
    const isTopContext = (contextId: number | undefined): boolean | null => {
      const frame = contextId === undefined ? undefined : frameOfContext.get(contextId);
      return frame === undefined || topFrame === null ? null : frame === topFrame;
    };
    type Message = {
      name?: string;
      payload?: string;
      executionContextId?: number;
      type?: string;
      message?: string;
      defaultPrompt?: string;
      url?: string;
      context?: { id?: number; auxData?: { frameId?: string } };
      frame?: { id?: string; parentId?: string };
    };
    dbg.on("message", (_e, method, params: Message) => {
      if (method === "Runtime.executionContextCreated" && typeof params.context?.id === "number" && params.context.auxData?.frameId) {
        frameOfContext.set(params.context.id, params.context.auxData.frameId);
      }
      if (method === "Runtime.executionContextDestroyed" && typeof params.executionContextId === "number") frameOfContext.delete(params.executionContextId);
      if (method === "Runtime.executionContextsCleared") frameOfContext.clear();
      if (method === "Page.frameNavigated" && params.frame?.id && !params.frame.parentId) topFrame = params.frame.id;
      if (method === "Runtime.bindingCalled" && params.name === "__driftReport") void this.answer(wc, ctx, secret, params, isTopContext(params.executionContextId));
      if (method === "Page.javascriptDialogOpening" && !this.dialogHandler) {
        void wc.debugger.sendCommand("Page.handleJavaScriptDialog", { accept: false }).catch(() => undefined);
      }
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
    try {
      const tree = (await dbg.sendCommand("Page.getFrameTree")) as { frameTree?: { frame?: { id?: string } } };
      topFrame ??= tree.frameTree?.frame?.id ?? null;
    } catch {
      void 0;
    }
    const added = (await dbg.sendCommand("Page.addScriptToEvaluateOnNewDocument", { source: this.sourceFor(ctx, secret) })) as { identifier?: string };
    this.installed.set(wc, { ctx, identifier: added.identifier ?? null, secret });
    wc.once("destroyed", () => this.installed.delete(wc));
  }

  private sourceFor(ctx: PageContext, secret: string): string {
    const sources = this.providers.flatMap((p) => {
      const source = p.provide(ctx);
      return source ? [`/* ${p.name} */\n${source}`] : [];
    });
    return [prelude(secret), ...sources].join("\n;\n");
  }

  refresh(): void {
    for (const [wc, entry] of [...this.installed]) {
      if (wc.isDestroyed() || !wc.debugger.isAttached()) {
        this.installed.delete(wc);
        continue;
      }
      void (async () => {
        try {
          if (entry.identifier) await wc.debugger.sendCommand("Page.removeScriptToEvaluateOnNewDocument", { identifier: entry.identifier });
          const added = (await wc.debugger.sendCommand("Page.addScriptToEvaluateOnNewDocument", { source: this.sourceFor(entry.ctx, entry.secret) })) as { identifier?: string };
          entry.identifier = added.identifier ?? null;
        } catch {
          void 0;
        }
      })();
    }
  }

  private async answer(wc: WebContents, ctx: PageContext, secret: string, params: { payload?: string; executionContextId?: number }, topContext: boolean | null = null): Promise<void> {
    let call: { id: number; cmd: string; args: Record<string, unknown>; isTop: boolean };
    if ((params.payload?.length ?? 0) > MAX_CALL_CHARS) return;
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
        isTop: topContext ?? call.isTop === true,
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
    let encoded: string;
    try {
      encoded = JSON.stringify(value ?? null) ?? "null";
    } catch {
      ok = false;
      encoded = JSON.stringify("the answer could not be sent");
    }
    const expression = `window.__driftReply && window.__driftReply(${call.id}, ${ok}, ${encoded}, ${JSON.stringify(secret)})`;
    try {
      await wc.debugger.sendCommand("Runtime.evaluate", { expression, contextId: params.executionContextId });
    } catch {
      void 0;
    }
  }
}
