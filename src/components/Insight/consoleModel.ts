import { Cdp, Signal } from "./cdp";
import type { ExceptionDetails, Payload, RemoteObject, StackTrace } from "./protocol";

export type Level = "verbose" | "info" | "warning" | "error";

export interface ConsoleMessage {
  id: number;
  /** Where it came from: the page's `console`, an uncaught exception, the
   * browser's own log (network errors, violations), a line typed at the
   * prompt and its result, or a navigation marker under "Preserve log". */
  kind: "console" | "exception" | "log" | "input" | "result" | "navigation";
  level: Level;
  /** The console method (`log`, `table`, `startGroup`…) or log source. */
  type: string;
  args: RemoteObject[];
  /** Plain text, for messages without `args`. */
  text: string;
  url?: string;
  line?: number;
  column?: number;
  scriptId?: string;
  stack?: StackTrace;
  timestamp: number;
  count: number;
  /** The groups this message sits inside, outermost first. */
  groups: number[];
  /** Set on a group's own header row. */
  groupCollapsed?: boolean;
  /** For a `result`: whether it threw. */
  thrown?: boolean;
}

const MAX_MESSAGES = 2000;

const API_LEVEL: Record<string, Level> = {
  debug: "verbose",
  error: "error",
  assert: "error",
  warning: "warning",
};

/** A short key two consecutive messages must share to fold into one row
 * with a counter, as Chrome's console does. */
function signature(m: ConsoleMessage): string {
  const args = m.args
    .map((a) => (a.objectId ? `${a.type}:${a.description ?? ""}` : `${a.type}:${String(a.value ?? a.unserializableValue ?? a.description)}`))
    .join("|");
  return `${m.kind}|${m.level}|${m.type}|${m.text}|${m.url ?? ""}|${m.line ?? ""}|${args}`;
}

export class ConsoleModel {
  readonly changed = new Signal();
  messages: ConsoleMessage[] = [];
  preserveLog = false;
  private nextId = 1;
  private groupStack: number[] = [];

  constructor(private cdp: Cdp) {
    cdp.on("Runtime.consoleAPICalled", (p) => this.onApi(p));
    cdp.on("Runtime.exceptionThrown", (p) => this.onException(p.exceptionDetails, p.timestamp));
    cdp.on("Log.entryAdded", (p) => this.onLog(p.entry));
    cdp.on("Runtime.executionContextsCleared", () => {
      if (!this.preserveLog) this.clearLocal();
    });
  }

  private push(message: Omit<ConsoleMessage, "id" | "count" | "groups">): ConsoleMessage {
    const full: ConsoleMessage = { ...message, id: this.nextId++, count: 1, groups: [...this.groupStack] };
    const last = this.messages[this.messages.length - 1];
    if (
      last &&
      full.kind !== "input" &&
      full.kind !== "result" &&
      full.type !== "startGroup" &&
      full.type !== "startGroupCollapsed" &&
      last.groups.length === full.groups.length &&
      signature(last) === signature(full)
    ) {
      last.count++;
      this.changed.notifySoon();
      return last;
    }
    this.messages.push(full);
    if (this.messages.length > MAX_MESSAGES) this.messages.splice(0, this.messages.length - MAX_MESSAGES);
    this.changed.notifySoon();
    return full;
  }

  private onApi(p: Payload) {
    const type: string = p.type;
    if (type === "clear") {
      this.clearLocal();
      this.push({ kind: "console", level: "info", type: "clear", args: [], text: "", timestamp: p.timestamp });
      return;
    }
    if (type === "endGroup") {
      this.groupStack.pop();
      return;
    }
    const frame = p.stackTrace?.callFrames?.[0];
    const message = this.push({
      kind: "console",
      level: API_LEVEL[type] ?? "info",
      type,
      args: p.args ?? [],
      text: "",
      url: frame?.url,
      line: frame?.lineNumber,
      column: frame?.columnNumber,
      scriptId: frame?.scriptId,
      stack: p.stackTrace,
      timestamp: p.timestamp,
      groupCollapsed: type === "startGroupCollapsed" ? true : undefined,
    });
    if (type === "startGroup" || type === "startGroupCollapsed") this.groupStack.push(message.id);
  }

  onException(details: ExceptionDetails, timestamp: number) {
    const frame = details.stackTrace?.callFrames?.[0];
    const description = details.exception?.description ?? "";
    this.push({
      kind: "exception",
      level: "error",
      type: "error",
      args: details.exception && !description ? [details.exception] : [],
      text: description ? `${details.text} ${description}` : details.text,
      url: frame?.url ?? details.url,
      line: frame?.lineNumber ?? details.lineNumber,
      column: frame?.columnNumber ?? details.columnNumber,
      scriptId: frame?.scriptId ?? details.scriptId,
      stack: details.stackTrace,
      timestamp: timestamp ?? Date.now(),
    });
  }

  private onLog(entry: Payload) {
    const frame = entry.stackTrace?.callFrames?.[0];
    this.push({
      kind: "log",
      level: entry.level,
      type: entry.source,
      args: entry.args ?? [],
      text: entry.text,
      url: frame?.url ?? entry.url,
      line: frame?.lineNumber ?? entry.lineNumber,
      scriptId: frame?.scriptId,
      stack: entry.stackTrace,
      timestamp: entry.timestamp,
    });
  }

  setPreserveLog(on: boolean) {
    this.preserveLog = on;
    this.changed.notify();
  }

  addInput(code: string) {
    this.push({ kind: "input", level: "info", type: "input", args: [], text: code, timestamp: Date.now() });
  }

  addResult(result: RemoteObject, thrown: boolean, details?: ExceptionDetails) {
    const frame = details?.stackTrace?.callFrames?.[0];
    this.push({
      kind: "result",
      level: thrown ? "error" : "info",
      type: "result",
      args: [result],
      text: thrown && details ? details.text : "",
      thrown,
      url: frame?.url,
      line: frame?.lineNumber,
      stack: details?.stackTrace,
      timestamp: Date.now(),
    });
  }

  addNavigation(url: string) {
    this.groupStack = [];
    this.push({ kind: "navigation", level: "info", type: "navigation", args: [], text: url, timestamp: Date.now() });
  }

  private clearLocal() {
    this.messages = [];
    this.groupStack = [];
    this.changed.notifySoon();
  }

  /** The Clear button: also tells the page to forget what it would replay
   * the next time the tools attach. */
  clear() {
    this.clearLocal();
    this.cdp.fire("Runtime.discardConsoleEntries");
    this.cdp.fire("Log.clear");
  }
}
