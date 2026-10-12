import { Cdp, Signal, Store } from "./cdp";
import { ConsoleModel } from "./consoleModel";
import { DebuggerModel } from "./debuggerModel";
import { DomModel } from "./domModel";
import { EmulationModel } from "./emulation";
import { NetworkModel } from "./networkModel";
import { HIGHLIGHT_CONFIG, type Payload } from "./protocol";

/** Sessions being taken down, by tab. */
const detaching = new Map<string, Promise<void>>();

export type PaneId = "elements" | "console" | "sources" | "network" | "performance" | "memory" | "application" | "rendering";

export interface ExecutionContext {
  id: number;
  name: string;
  origin: string;
  frameId?: string;
  isDefault: boolean;
}

/** A request from one pane to show something in another: a node from the
 * Console in Elements, a stack frame in Sources, a request in Network. */
export interface RevealRequest {
  pane: PaneId;
  seq: number;
  sourceId?: string;
  line?: number;
  column?: number;
  requestKey?: string;
}

/** Every protocol event any pane listens to. Asked for once, up front, so
 * nothing that happens while a pane is not showing is missed. */
const EVENTS = [
  "Runtime.consoleAPICalled",
  "Runtime.exceptionThrown",
  "Runtime.executionContextCreated",
  "Runtime.executionContextDestroyed",
  "Runtime.executionContextsCleared",
  "Runtime.inspectRequested",
  "Log.entryAdded",
  "Page.frameNavigated",
  "Page.domContentEventFired",
  "Page.loadEventFired",
  "DOM.documentUpdated",
  "DOM.setChildNodes",
  "DOM.childNodeInserted",
  "DOM.childNodeRemoved",
  "DOM.childNodeCountUpdated",
  "DOM.attributeModified",
  "DOM.attributeRemoved",
  "DOM.characterDataModified",
  "DOM.inlineStyleInvalidated",
  "DOM.shadowRootPushed",
  "DOM.shadowRootPopped",
  "DOM.pseudoElementAdded",
  "DOM.pseudoElementRemoved",
  "CSS.styleSheetAdded",
  "CSS.styleSheetRemoved",
  "CSS.styleSheetChanged",
  "Overlay.inspectNodeRequested",
  "Overlay.inspectModeCanceled",
  "Network.requestWillBeSent",
  "Network.requestWillBeSentExtraInfo",
  "Network.responseReceived",
  "Network.responseReceivedExtraInfo",
  "Network.dataReceived",
  "Network.loadingFinished",
  "Network.loadingFailed",
  "Network.requestServedFromCache",
  "Network.webSocketCreated",
  "Network.webSocketWillSendHandshakeRequest",
  "Network.webSocketHandshakeResponseReceived",
  "Network.webSocketFrameSent",
  "Network.webSocketFrameReceived",
  "Network.webSocketClosed",
  "Network.eventSourceMessageReceived",
  "Debugger.scriptParsed",
  "Debugger.paused",
  "Debugger.resumed",
  "Debugger.breakpointResolved",
  "DOMStorage.domStorageItemAdded",
  "DOMStorage.domStorageItemRemoved",
  "DOMStorage.domStorageItemUpdated",
  "DOMStorage.domStorageItemsCleared",
  "ServiceWorker.workerRegistrationUpdated",
  "ServiceWorker.workerVersionUpdated",
  "HeapProfiler.reportHeapSnapshotProgress",
];

export class DevtoolsSession {
  readonly cdp: Cdp;
  readonly console: ConsoleModel;
  readonly network: NetworkModel;
  readonly debugger: DebuggerModel;
  readonly dom: DomModel;
  readonly emulation: EmulationModel;
  readonly state = new Store<"attaching" | "ready" | "failed">("attaching");
  readonly pageChanged = new Signal();
  readonly contextsChanged = new Signal();
  readonly inspecting = new Store(false);
  readonly reveal = new Store<RevealRequest | null>(null);
  contexts = new Map<number, ExecutionContext>();
  mainFrameId?: string;
  url = "";
  error = "";
  private revealSeq = 0;

  constructor(readonly tabId: string) {
    this.cdp = new Cdp(tabId);
    this.console = new ConsoleModel(this.cdp);
    this.network = new NetworkModel(this.cdp);
    this.debugger = new DebuggerModel(this.cdp, () => this.mainFrameId);
    this.dom = new DomModel(this.cdp);
    this.emulation = new EmulationModel(this.cdp);

    this.cdp.on("Runtime.executionContextCreated", (p) => {
      const c = p.context;
      this.contexts.set(c.id, {
        id: c.id,
        name: c.name,
        origin: c.origin,
        frameId: c.auxData?.frameId,
        isDefault: Boolean(c.auxData?.isDefault),
      });
      this.contextsChanged.notifySoon();
    });
    this.cdp.on("Runtime.executionContextDestroyed", (p) => {
      this.contexts.delete(p.executionContextId);
      this.contextsChanged.notifySoon();
    });
    this.cdp.on("Runtime.executionContextsCleared", () => {
      this.contexts.clear();
      this.contextsChanged.notifySoon();
    });
    this.cdp.on("Page.frameNavigated", (p) => {
      if (p.frame.parentId) return;
      this.mainFrameId = p.frame.id;
      this.network.mainFrameId = p.frame.id;
      this.url = p.frame.url;
      if (this.console.preserveLog) this.console.addNavigation(p.frame.url);
      this.pageChanged.notify();
    });
    this.cdp.on("Overlay.inspectNodeRequested", (p) => {
      this.setInspecting(false);
      void this.dom.revealBackend(p.backendNodeId).then(() => this.show("elements"));
    });
    this.cdp.on("Overlay.inspectModeCanceled", () => this.inspecting.set(false));
    this.cdp.on("Runtime.inspectRequested", (p) => {
      // `inspect(el)` typed in the Console.
      if (p.object?.subtype === "node" && p.object.objectId) {
        void this.dom.revealObject(p.object.objectId).then(() => this.show("elements"));
      }
    });
  }

  async attach(): Promise<void> {
    try {
      // A session for this tab that is still being taken down must finish
      // first, or its "disable" calls could land after this one's "enable".
      await detaching.get(this.tabId);
      await this.cdp.listen(EVENTS);
      await this.cdp.send("Page.enable");
      const { frameTree } = await this.cdp.send("Page.getFrameTree");
      this.mainFrameId = frameTree.frame.id;
      this.network.mainFrameId = frameTree.frame.id;
      this.url = frameTree.frame.url;
      // The console replays what the page already logged on enable.
      await this.cdp.send("Runtime.enable");
      this.cdp.fire("Log.enable");
      await this.cdp.send("Network.enable", { maxPostDataSize: 65536 });
      await this.cdp.send("DOM.enable");
      await this.cdp.send("CSS.enable").catch(() => {});
      this.cdp.fire("Overlay.enable");
      await this.debugger.start();
      this.state.set("ready");
      this.pageChanged.notify();
    } catch (e) {
      this.error = String(e);
      this.state.set("failed");
    }
  }

  /** Puts the page back as it was before the tools attached: nothing
   * paused, no breakpoints, no throttling or emulation left behind. */
  detach(): void {
    const { cdp } = this;
    if (!cdp.attached) return;
    const calls: [string, object?][] = [
      ["Overlay.setInspectMode", { mode: "none", highlightConfig: HIGHLIGHT_CONFIG }],
      ["Overlay.hideHighlight"],
      ["Debugger.disable"],
      ["Network.setCacheDisabled", { cacheDisabled: false }],
      ["Network.setBlockedURLs", { urls: [] }],
      ["Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }],
      ["Network.disable"],
      ["Overlay.disable"],
      ["CSS.disable"],
      ["DOM.disable"],
      ["Log.disable"],
      ["Runtime.disable"],
      ["Profiler.disable"],
      ["HeapProfiler.disable"],
      ["Performance.disable"],
      ["DOMStorage.disable"],
      ["ServiceWorker.disable"],
      ...this.emulation.resetCalls(),
    ];
    const done = Promise.all(calls.map(([method, params]) => cdp.send(method, params).catch(() => {}))).then(() => {
      cdp.dispose();
      if (detaching.get(this.tabId) === done) detaching.delete(this.tabId);
    });
    detaching.set(this.tabId, done);
  }

  setInspecting(on: boolean) {
    this.inspecting.set(on);
    this.cdp.fire("Overlay.setInspectMode", { mode: on ? "searchForNode" : "none", highlightConfig: HIGHLIGHT_CONFIG });
  }

  show(pane: PaneId, details: Omit<RevealRequest, "pane" | "seq"> = {}) {
    this.reveal.set({ pane, seq: ++this.revealSeq, ...details });
  }

  /** Opens a script position in Sources — a console link, a stack frame. */
  showLocation(scriptId: string | undefined, url: string | undefined, line: number, column = 0): boolean {
    const location = this.debugger.uiLocation(scriptId, url, line, column);
    if (!location) return false;
    this.show("sources", location);
    return true;
  }

  /** The default context of the main frame: where the Console runs code
   * unless another frame is picked. */
  mainContextId(): number | undefined {
    for (const c of this.contexts.values()) if (c.isDefault && c.frameId === this.mainFrameId) return c.id;
    return undefined;
  }

  /** Selects the element under a point of the page (the context menu's
   * "Inspect"); `x`/`y` are the webview's raw pixels. */
  async inspectAt(x: number, y: number) {
    try {
      const { result } = await this.cdp.send("Runtime.evaluate", { expression: "window.devicePixelRatio", returnByValue: true });
      const ratio = Number(result.value) || 1;
      const { backendNodeId } = (await this.cdp.send("DOM.getNodeForLocation", {
        x: Math.round(x / ratio),
        y: Math.round(y / ratio),
        includeUserAgentShadowDOM: false,
        ignorePointerEventsNone: true,
      })) as Payload;
      if (backendNodeId) await this.dom.revealBackend(backendNodeId);
    } catch {
      /* nothing there, or the page moved on */
    }
    this.show("elements");
  }
}

const MAX_SESSIONS = 6;
const sessions = new Map<string, DevtoolsSession>();

/** The tools' session for a tab, attached on first use. Sessions stay
 * alive while the panel is open, so switching back to a tab finds its
 * console and network log as they were — a handful at most. */
export function sessionFor(tabId: string): DevtoolsSession {
  let session = sessions.get(tabId);
  if (session) {
    sessions.delete(tabId);
    sessions.set(tabId, session);
    return session;
  }
  session = new DevtoolsSession(tabId);
  sessions.set(tabId, session);
  void session.attach();
  while (sessions.size > MAX_SESSIONS) {
    const oldest = sessions.keys().next().value;
    if (oldest === undefined) break;
    sessions.get(oldest)?.detach();
    sessions.delete(oldest);
  }
  return session;
}

export function closeSession(tabId: string) {
  sessions.get(tabId)?.detach();
  sessions.delete(tabId);
}

export function closeAllSessions() {
  sessions.forEach((s) => s.detach());
  sessions.clear();
}

/** Takes the element highlight and picker off every tab but this one —
 * they belong to the page in front. */
export function quietOtherSessions(tabId: string) {
  sessions.forEach((s, id) => {
    if (id === tabId) return;
    if (s.inspecting.value()) s.setInspecting(false);
    s.dom.highlight(null);
  });
}
