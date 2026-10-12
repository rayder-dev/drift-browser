import { N_ } from "../../i18n";
import { Cdp, Signal } from "./cdp";
import type { DebuggerCallFrame, Payload, RemoteObject, StackTrace, StyleSheetHeader } from "./protocol";
import { decodeDataUrl, SourceMap, sourceMapUrlOf } from "./sourceMap";
import { languageOf, type Language } from "./syntax";

export interface ScriptInfo {
  scriptId: string;
  url: string;
  startLine: number;
  startColumn: number;
  endLine: number;
  executionContextId: number;
  sourceMapURL?: string;
  isModule?: boolean;
  length?: number;
}

/** A file as the Sources pane shows it: a network resource, a script with
 * no URL of its own (`eval`, `new Function`), or an original source a
 * source map points at. */
export interface UISource {
  id: string;
  url: string;
  kind: "document" | "script" | "stylesheet" | "resource" | "eval" | "mapped";
  language: Language;
  /** Resource type from the page's resource tree (Image, Font…). */
  resourceType?: string;
  mimeType?: string;
  frameId?: string;
  scriptIds: string[];
  styleSheetIds: string[];
  /** For a mapped source: which map, which of its sources. */
  mapped?: { map: SourceMap; index: number; generatedUrl: string };
}

export interface Breakpoint {
  key: string;
  sourceId: string;
  /** Line and column in the source's own text, zero-based. */
  line: number;
  column?: number;
  condition: string;
  logpoint: boolean;
  enabled: boolean;
  /** What the protocol knows it as, while set. */
  cdpId?: string;
}

export interface Paused {
  callFrames: DebuggerCallFrame[];
  reason: string;
  data?: Payload;
  hitBreakpoints?: string[];
  asyncStackTrace?: StackTrace;
}

export interface UILocation {
  sourceId: string;
  line: number;
  column: number;
}

export interface SearchMatch {
  sourceId: string;
  line: number;
  text: string;
}

export const EVENT_BREAKPOINTS: { category: string; events: string[]; instrumentation?: boolean }[] = [
  { category: N_("Mouse"), events: ["click", "dblclick", "mousedown", "mouseup", "mousemove", "mouseover", "mouseout", "mouseenter", "mouseleave", "wheel", "contextmenu"] },
  { category: N_("Keyboard"), events: ["keydown", "keyup", "keypress", "input"] },
  { category: N_("Pointer"), events: ["pointerdown", "pointerup", "pointermove", "pointerover", "pointerout", "pointercancel"] },
  { category: N_("Touch"), events: ["touchstart", "touchmove", "touchend", "touchcancel"] },
  { category: N_("Control"), events: ["resize", "scroll", "scrollend", "focus", "blur", "select", "change", "submit", "reset"] },
  { category: N_("Load"), events: ["load", "beforeunload", "unload", "abort", "error", "hashchange", "popstate", "DOMContentLoaded"] },
  { category: N_("Clipboard"), events: ["copy", "cut", "paste"] },
  { category: N_("Drag / drop"), events: ["drag", "dragstart", "dragend", "dragenter", "dragleave", "dragover", "drop"] },
  { category: N_("Media"), events: ["play", "pause", "playing", "ended", "volumechange", "seeked"] },
  { category: N_("Timer"), events: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "setTimeout.callback", "setInterval.callback"], instrumentation: true },
  { category: N_("Animation"), events: ["requestAnimationFrame", "cancelAnimationFrame", "requestAnimationFrame.callback"], instrumentation: true },
  { category: N_("Script"), events: ["scriptFirstStatement", "scriptBlockedByCSP"], instrumentation: true },
];

const INSTRUMENTATION = new Set(EVENT_BREAKPOINTS.filter((c) => c.instrumentation).flatMap((c) => c.events));

let nextBreakpointKey = 1;

export class DebuggerModel {
  readonly changed = new Signal();
  /** Changes to `paused` (and the selected frame), separately: the code
   * view follows these, and they are rare compared to script parsing. */
  readonly pauseChanged = new Signal();
  scripts = new Map<string, ScriptInfo>();
  styleSheets = new Map<string, StyleSheetHeader>();
  sources = new Map<string, UISource>();
  breakpoints: Breakpoint[] = [];
  paused: Paused | null = null;
  selectedFrame = 0;
  active = true;
  pauseOnExceptions: "none" | "uncaught" | "all" = "none";
  watches: string[] = [];
  xhrBreakpoints: { url: string; enabled: boolean }[] = [];
  eventBreakpoints = new Set<string>();
  domBreakpoints: { nodeId: number; type: string; label: string }[] = [];
  private maps = new Map<string, Promise<SourceMap | null>>();
  private scriptMaps = new Map<string, SourceMap>();
  private contentCache = new Map<string, Promise<string>>();
  private resourceTreeTimer: number | undefined;

  constructor(
    private cdp: Cdp,
    private mainFrameId: () => string | undefined,
  ) {
    cdp.on("Debugger.scriptParsed", (p) => this.onScript(p));
    cdp.on("Debugger.paused", (p) => {
      this.paused = p;
      this.selectedFrame = 0;
      this.pauseChanged.notify();
      this.changed.notifySoon();
    });
    cdp.on("Debugger.resumed", () => {
      this.paused = null;
      this.pauseChanged.notify();
      this.changed.notifySoon();
    });
    cdp.on("Debugger.breakpointResolved", () => this.changed.notifySoon());
    cdp.on("CSS.styleSheetAdded", (p) => {
      const header: StyleSheetHeader = p.header;
      this.styleSheets.set(header.styleSheetId, header);
      if (header.sourceURL && !header.isInline) {
        const source = this.ensureSource(header.sourceURL, "stylesheet", header.frameId);
        if (!source.styleSheetIds.includes(header.styleSheetId)) source.styleSheetIds.push(header.styleSheetId);
        if (header.sourceMapURL) void this.loadMap(header.sourceMapURL, header.sourceURL);
      }
      this.changed.notifySoon();
    });
    cdp.on("CSS.styleSheetRemoved", (p) => this.styleSheets.delete(p.styleSheetId));
    cdp.on("Runtime.executionContextsCleared", () => {
      // A navigation: the old page's scripts are gone. Breakpoints stay —
      // they are set by URL and come back with the scripts.
      this.scripts.clear();
      this.styleSheets.clear();
      this.sources.clear();
      this.scriptMaps.clear();
      this.maps.clear();
      this.contentCache.clear();
      this.paused = null;
      this.pauseChanged.notify();
      this.changed.notifySoon();
    });
    cdp.on("Page.frameNavigated", () => this.refreshResourcesSoon());
    cdp.on("Page.loadEventFired", () => this.refreshResourcesSoon());
  }

  /** Applies the settings that live in the page's debugger to a fresh
   * attach. */
  async start() {
    await this.cdp.send("Debugger.enable", { maxScriptsCacheSize: 100_000_000 }).catch(() => {});
    this.cdp.fire("Debugger.setAsyncCallStackDepth", { maxDepth: 32 });
    this.cdp.fire("Debugger.setPauseOnExceptions", { state: this.pauseOnExceptions });
    this.cdp.fire("Debugger.setBreakpointsActive", { active: this.active });
    this.refreshResourcesSoon(0);
  }

  // ---- sources ------------------------------------------------------------

  private ensureSource(url: string, kind: UISource["kind"], frameId?: string, resourceType?: string, mimeType?: string): UISource {
    let source = this.sources.get(url);
    if (!source) {
      source = {
        id: url,
        url,
        kind,
        language: languageOf(url, mimeType ?? (kind === "stylesheet" ? "text/css" : kind === "document" ? "text/html" : undefined)),
        frameId,
        resourceType,
        mimeType,
        scriptIds: [],
        styleSheetIds: [],
      };
      this.sources.set(url, source);
    } else {
      // A script first seen through the debugger, then found to be the
      // page's document (inline scripts), is the document.
      if (kind === "document") {
        source.kind = "document";
        source.language = "html";
      }
      source.frameId ??= frameId;
      source.resourceType ??= resourceType;
      source.mimeType ??= mimeType;
    }
    return source;
  }

  private onScript(p: Payload) {
    const script: ScriptInfo = {
      scriptId: p.scriptId,
      url: p.url,
      startLine: p.startLine,
      startColumn: p.startColumn,
      endLine: p.endLine,
      executionContextId: p.executionContextId,
      sourceMapURL: p.sourceMapURL,
      isModule: p.isModule,
      length: p.length,
    };
    this.scripts.set(script.scriptId, script);
    if (script.url && !script.url.startsWith("chrome-extension:")) {
      const inline = script.startLine > 0 || script.startColumn > 0;
      const source = this.ensureSource(script.url, inline ? "document" : "script");
      source.scriptIds.push(script.scriptId);
      if (script.sourceMapURL) {
        void this.loadMap(script.sourceMapURL, script.url).then((map) => {
          if (map) this.scriptMaps.set(script.scriptId, map);
        });
      }
    } else if (!script.url && p.hasSourceURL === false && p.length > 0 && p.executionContextAuxData?.isDefault !== false) {
      // Code with no URL: what `eval` and `new Function` run. Chrome lists
      // these as "VM" scripts.
      const id = `vm:${script.scriptId}`;
      this.sources.set(id, {
        id,
        url: `VM${script.scriptId}`,
        kind: "eval",
        language: "js",
        scriptIds: [script.scriptId],
        styleSheetIds: [],
      });
    }
    this.changed.notifySoon();
  }

  private refreshResourcesSoon(delay = 300) {
    window.clearTimeout(this.resourceTreeTimer);
    this.resourceTreeTimer = window.setTimeout(() => void this.refreshResources(), delay);
  }

  private async refreshResources() {
    try {
      const { frameTree } = await this.cdp.send("Page.getResourceTree");
      const walk = (tree: Payload) => {
        this.ensureSource(tree.frame.url, "document", tree.frame.id, "Document", tree.frame.mimeType);
        for (const r of tree.resources ?? []) {
          if (r.url.startsWith("data:")) continue;
          const kind = r.type === "Script" ? "script" : r.type === "Stylesheet" ? "stylesheet" : r.type === "Document" ? "document" : "resource";
          this.ensureSource(r.url, kind, tree.frame.id, r.type, r.mimeType);
        }
        (tree.childFrames ?? []).forEach(walk);
      };
      walk(frameTree);
      this.changed.notifySoon();
    } catch {
      /* the page went away mid-call */
    }
  }

  private async loadMap(sourceMapURL: string, generatedUrl: string): Promise<SourceMap | null> {
    const mapUrl = sourceMapUrlOf(sourceMapURL, generatedUrl);
    if (!mapUrl) return null;
    const key = `${mapUrl}\n${generatedUrl}`;
    let pending = this.maps.get(key);
    if (!pending) {
      pending = (async () => {
        try {
          const text = mapUrl.startsWith("data:") ? decodeDataUrl(mapUrl) : await this.fetchText(mapUrl);
          const map = new SourceMap(text, mapUrl.startsWith("data:") ? generatedUrl : mapUrl);
          map.sources.forEach((url, index) => {
            if (this.sources.has(url) && this.sources.get(url)?.kind !== "mapped") return;
            this.sources.set(url, {
              id: url,
              url,
              kind: "mapped",
              language: languageOf(url),
              scriptIds: [],
              styleSheetIds: [],
              mapped: { map, index, generatedUrl },
            });
          });
          this.changed.notifySoon();
          return map;
        } catch {
          return null;
        }
      })();
      this.maps.set(key, pending);
    }
    return pending;
  }

  /** Loads a URL the way the page would, through the browser's network
   * stack — the chrome's own `fetch` would run into CORS. */
  async fetchText(url: string): Promise<string> {
    const { resource } = await this.cdp.send("Network.loadNetworkResource", {
      frameId: this.mainFrameId(),
      url,
      options: { disableCache: false, includeCredentials: true },
    });
    if (!resource.success || !resource.stream) {
      throw new Error(resource.netErrorName || `HTTP ${resource.httpStatusCode}`);
    }
    let text = "";
    const chunks: Uint8Array[] = [];
    for (;;) {
      const chunk = await this.cdp.send("IO.read", { handle: resource.stream, size: 1 << 20 });
      if (chunk.base64Encoded) chunks.push(Uint8Array.from(atob(chunk.data), (c) => c.charCodeAt(0)));
      else text += chunk.data;
      if (chunk.eof) break;
    }
    this.cdp.fire("IO.close", { handle: resource.stream });
    if (chunks.length > 0) {
      const total = chunks.reduce((n, c) => n + c.length, 0);
      const all = new Uint8Array(total);
      let at = 0;
      chunks.forEach((c) => {
        all.set(c, at);
        at += c.length;
      });
      text += new TextDecoder().decode(all);
    }
    return text;
  }

  /** The text of a source, fetched once and remembered. */
  content(source: UISource): Promise<string> {
    let pending = this.contentCache.get(source.id);
    if (!pending) {
      pending = this.loadContent(source);
      pending.catch(() => this.contentCache.delete(source.id));
      this.contentCache.set(source.id, pending);
    }
    return pending;
  }

  private async loadContent(source: UISource): Promise<string> {
    if (source.mapped) {
      const embedded = source.mapped.map.sourcesContent[source.mapped.index];
      if (embedded != null) return embedded;
      return this.fetchText(source.url);
    }
    if (source.kind === "eval" || (source.kind === "script" && source.scriptIds.length === 1)) {
      const { scriptSource } = await this.cdp.send("Debugger.getScriptSource", { scriptId: source.scriptIds[0] });
      return scriptSource;
    }
    if (source.kind === "stylesheet" && source.styleSheetIds.length > 0) {
      try {
        const { text } = await this.cdp.send("CSS.getStyleSheetText", { styleSheetId: source.styleSheetIds[0] });
        return text;
      } catch {
        /* fall through to the resource itself */
      }
    }
    const { content, base64Encoded } = await this.cdp.send("Page.getResourceContent", {
      frameId: source.frameId ?? this.mainFrameId(),
      url: source.url,
    });
    return base64Encoded ? (source.resourceType === "Image" ? content : decodeDataUrl(`data:;base64,${content}`)) : content;
  }

  /** Where a position in a running script shows in the Sources pane. */
  uiLocation(scriptId: string | undefined, url: string | undefined, line: number, column = 0): UILocation | null {
    const script = scriptId ? this.scripts.get(scriptId) : undefined;
    if (script) {
      const map = this.scriptMaps.get(script.scriptId);
      if (map) {
        const original = map.originalPosition(line, column);
        if (original) return { sourceId: map.sources[original.source], line: original.line, column: original.column };
      }
      if (script.url && this.sources.has(script.url)) return { sourceId: script.url, line, column };
      if (this.sources.has(`vm:${script.scriptId}`)) return { sourceId: `vm:${script.scriptId}`, line, column };
    }
    if (url && this.sources.has(url)) return { sourceId: url, line, column };
    return null;
  }

  // ---- breakpoints --------------------------------------------------------

  breakpointsOf(sourceId: string): Breakpoint[] {
    return this.breakpoints.filter((b) => b.sourceId === sourceId);
  }

  async toggleBreakpoint(sourceId: string, line: number, column?: number) {
    const existing = this.breakpoints.find((b) => b.sourceId === sourceId && b.line === line);
    if (existing) {
      await this.removeBreakpoint(existing);
      return;
    }
    await this.addBreakpoint({ sourceId, line, column, condition: "", logpoint: false });
  }

  async addBreakpoint(spec: { sourceId: string; line: number; column?: number; condition: string; logpoint: boolean }) {
    const breakpoint: Breakpoint = { ...spec, key: `bp${nextBreakpointKey++}`, enabled: true };
    this.breakpoints.push(breakpoint);
    this.changed.notify();
    await this.install(breakpoint);
  }

  async editBreakpoint(breakpoint: Breakpoint, condition: string, logpoint: boolean) {
    await this.uninstall(breakpoint);
    breakpoint.condition = condition;
    breakpoint.logpoint = logpoint;
    if (breakpoint.enabled) await this.install(breakpoint);
    this.changed.notify();
  }

  async setBreakpointEnabled(breakpoint: Breakpoint, enabled: boolean) {
    breakpoint.enabled = enabled;
    if (enabled) await this.install(breakpoint);
    else await this.uninstall(breakpoint);
    this.changed.notify();
  }

  async removeBreakpoint(breakpoint: Breakpoint) {
    this.breakpoints = this.breakpoints.filter((b) => b !== breakpoint);
    this.changed.notify();
    await this.uninstall(breakpoint);
  }

  async removeAllBreakpoints() {
    const all = this.breakpoints;
    this.breakpoints = [];
    this.changed.notify();
    await Promise.all(all.map((b) => this.uninstall(b)));
  }

  private async install(breakpoint: Breakpoint) {
    const source = this.sources.get(breakpoint.sourceId);
    if (!source) return;
    const condition = breakpoint.logpoint
      ? `console.log(${breakpoint.condition || "''"}), false`
      : breakpoint.condition;
    try {
      let result: Payload;
      if (source.mapped) {
        const generated = source.mapped.map.generatedPosition(source.mapped.index, breakpoint.line);
        if (!generated) return;
        result = await this.cdp.send("Debugger.setBreakpointByUrl", {
          url: source.mapped.generatedUrl,
          lineNumber: generated.line,
          columnNumber: generated.column,
          condition,
        });
      } else if (source.kind === "eval") {
        result = await this.cdp.send("Debugger.setBreakpoint", {
          location: { scriptId: source.scriptIds[0], lineNumber: breakpoint.line, columnNumber: breakpoint.column },
          condition,
        });
      } else {
        result = await this.cdp.send("Debugger.setBreakpointByUrl", {
          url: source.url,
          lineNumber: breakpoint.line,
          columnNumber: breakpoint.column,
          condition,
        });
      }
      breakpoint.cdpId = result.breakpointId;
      this.changed.notifySoon();
    } catch {
      /* a breakpoint at that exact spot already exists, or the page left */
    }
  }

  private async uninstall(breakpoint: Breakpoint) {
    if (!breakpoint.cdpId) return;
    const id = breakpoint.cdpId;
    breakpoint.cdpId = undefined;
    await this.cdp.send("Debugger.removeBreakpoint", { breakpointId: id }).catch(() => {});
  }

  setActive(active: boolean) {
    this.active = active;
    this.cdp.fire("Debugger.setBreakpointsActive", { active });
    this.changed.notify();
  }

  setPauseOnExceptions(state: DebuggerModel["pauseOnExceptions"]) {
    this.pauseOnExceptions = state;
    this.cdp.fire("Debugger.setPauseOnExceptions", { state });
    this.changed.notify();
  }

  toggleEventBreakpoint(eventName: string, on: boolean) {
    if (on) this.eventBreakpoints.add(eventName);
    else this.eventBreakpoints.delete(eventName);
    if (INSTRUMENTATION.has(eventName)) {
      const method = on ? "EventBreakpoints.setInstrumentationBreakpoint" : "EventBreakpoints.removeInstrumentationBreakpoint";
      const legacy = on ? "DOMDebugger.setInstrumentationBreakpoint" : "DOMDebugger.removeInstrumentationBreakpoint";
      this.cdp.send(method, { eventName }).catch(() => this.cdp.fire(legacy, { eventName }));
    } else {
      this.cdp.fire(on ? "DOMDebugger.setEventListenerBreakpoint" : "DOMDebugger.removeEventListenerBreakpoint", { eventName });
    }
    this.changed.notify();
  }

  setXhrBreakpoint(url: string, enabled: boolean) {
    const existing = this.xhrBreakpoints.find((b) => b.url === url);
    if (existing) existing.enabled = enabled;
    else this.xhrBreakpoints.push({ url, enabled });
    this.cdp.fire(enabled ? "DOMDebugger.setXHRBreakpoint" : "DOMDebugger.removeXHRBreakpoint", { url });
    this.changed.notify();
  }

  removeXhrBreakpoint(url: string) {
    this.xhrBreakpoints = this.xhrBreakpoints.filter((b) => b.url !== url);
    this.cdp.fire("DOMDebugger.removeXHRBreakpoint", { url });
    this.changed.notify();
  }

  setDomBreakpoint(nodeId: number, type: string, label: string, on: boolean) {
    this.domBreakpoints = this.domBreakpoints.filter((b) => !(b.nodeId === nodeId && b.type === type));
    if (on) this.domBreakpoints.push({ nodeId, type, label });
    this.cdp.fire(on ? "DOMDebugger.setDOMBreakpoint" : "DOMDebugger.removeDOMBreakpoint", { nodeId, type });
    this.changed.notify();
  }

  // ---- stepping -----------------------------------------------------------

  resume() {
    this.cdp.fire("Debugger.resume", { terminateOnResume: false });
  }
  pause() {
    this.cdp.fire("Debugger.pause");
  }
  stepOver() {
    this.cdp.fire("Debugger.stepOver");
  }
  stepInto() {
    this.cdp.fire("Debugger.stepInto", { breakOnAsyncCall: true });
  }
  stepOut() {
    this.cdp.fire("Debugger.stepOut");
  }

  selectFrame(index: number) {
    this.selectedFrame = index;
    this.pauseChanged.notify();
    this.changed.notify();
  }

  /** Evaluates in the selected call frame while paused, globally
   * otherwise. */
  async evaluate(expression: string, silent = false): Promise<{ result: RemoteObject; exceptionDetails?: Payload }> {
    const frame = this.paused?.callFrames[this.selectedFrame];
    if (frame) {
      return this.cdp.send("Debugger.evaluateOnCallFrame", {
        callFrameId: frame.callFrameId,
        expression,
        objectGroup: "watch",
        includeCommandLineAPI: true,
        silent,
        generatePreview: true,
        throwOnSideEffect: false,
      });
    }
    return this.cdp.send("Runtime.evaluate", {
      expression,
      objectGroup: "watch",
      includeCommandLineAPI: true,
      silent,
      generatePreview: true,
      replMode: true,
    });
  }

  setWatches(watches: string[]) {
    this.watches = watches;
    this.changed.notify();
  }

  // ---- search -------------------------------------------------------------

  async search(query: string, caseSensitive: boolean, isRegex: boolean): Promise<SearchMatch[]> {
    if (!query) return [];
    const results: SearchMatch[] = [];
    let pattern: RegExp;
    try {
      pattern = new RegExp(isRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), caseSensitive ? "" : "i");
    } catch {
      return [];
    }
    const textual = [...this.sources.values()].filter(
      (s) => s.kind !== "resource" || /json|text|xml|svg|javascript/.test(s.mimeType ?? ""),
    );
    await Promise.all(
      textual.map(async (source) => {
        try {
          const text = await this.content(source);
          const lines = text.split("\n");
          for (let i = 0; i < lines.length && results.length < 5000; i++) {
            if (pattern.test(lines[i])) results.push({ sourceId: source.id, line: i, text: lines[i].slice(0, 300) });
          }
        } catch {
          /* not readable */
        }
      }),
    );
    return results;
  }
}
