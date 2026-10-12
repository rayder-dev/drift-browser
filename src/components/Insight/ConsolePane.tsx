import { CSSProperties, KeyboardEvent, ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Ban, ChevronRight, CircleX, Info } from "lucide-react";
import { t, N_ } from "../../i18n";
import { useSignal } from "./cdp";
import type { ConsoleMessage, Level } from "./consoleModel";
import { locationLabel } from "./format";
import { ObjectTree, ValueInline } from "./ObjectView";
import type { EvaluateResult, RemoteObject, StackTrace } from "./protocol";
import type { DevtoolsSession } from "./session";
import { Check, cx, Filter, Select, ToolButton, Toolbar, ToolSep } from "./ui";
import s from "./DevTools.module.css";

const HISTORY_KEY = "drift.devtools.consoleHistory";
const LEVELS: { id: Level; label: string }[] = [
  { id: "verbose", label: N_("Verbose") },
  { id: "info", label: N_("Info") },
  { id: "warning", label: N_("Warnings") },
  { id: "error", label: N_("Errors") },
];

const COMMAND_LINE_API = [
  "$0", "$1", "$2", "$3", "$4", "$", "$$", "$x", "$_", "clear", "copy", "debug", "dir", "dirxml", "getEventListeners",
  "inspect", "keys", "monitor", "monitorEvents", "profile", "profileEnd", "queryObjects", "table", "undebug",
  "unmonitor", "unmonitorEvents", "values",
];
const JS_WORDS = [
  "async", "await", "break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete", "do",
  "else", "export", "extends", "false", "finally", "for", "function", "if", "import", "in", "instanceof", "let",
  "new", "null", "return", "super", "switch", "this", "throw", "true", "try", "typeof", "undefined", "var", "void",
  "while", "yield",
];

function loadHistory(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((h) => typeof h === "string") : [];
  } catch {
    return [];
  }
}

function saveHistory(history: string[]) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(-300)));
  } catch {
    /* not remembered */
  }
}

// ---- formatting a message ----------------------------------------------------

const SAFE_STYLE = new Set([
  "color", "background", "background-color", "font-weight", "font-style", "font-size", "font-family",
  "text-decoration", "text-shadow", "padding", "padding-left", "padding-right", "padding-top", "padding-bottom",
  "border", "border-radius", "line-height", "letter-spacing",
]);

/** `%c` styles, limited to what can only change how the text looks. */
function parseStyle(css: string): CSSProperties {
  const style: Record<string, string> = {};
  for (const declaration of css.split(";")) {
    const colon = declaration.indexOf(":");
    if (colon < 0) continue;
    const name = declaration.slice(0, colon).trim().toLowerCase();
    const value = declaration.slice(colon + 1).trim();
    if (!SAFE_STYLE.has(name) || /url\(|expression\(/i.test(value)) continue;
    const key = name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
    style[key] = name === "font-size" ? `${Math.min(parseFloat(value) || 12, 40)}px` : value;
  }
  return { ...style, display: style.padding || style.border ? "inline-block" : undefined } as CSSProperties;
}

function asText(obj: RemoteObject): string {
  if (obj.type === "string") return String(obj.value ?? "");
  return obj.unserializableValue ?? obj.description ?? String(obj.value);
}

/** The message's arguments, with a format string in the first one applied
 * (`%s %d %i %f %o %O %c`), the rest after it. */
function formatArgs(args: RemoteObject[], session: DevtoolsSession): ReactNode[] {
  const out: ReactNode[] = [];
  let rest = args;
  if (args[0]?.type === "string" && String(args[0].value).includes("%")) {
    const format = String(args[0].value);
    rest = args.slice(1);
    let style: CSSProperties | undefined;
    let buffer = "";
    let key = 0;
    const flush = () => {
      if (!buffer) return;
      out.push(
        <span key={`f${key++}`} style={style}>
          {buffer}
        </span>,
      );
      buffer = "";
    };
    for (let i = 0; i < format.length; i++) {
      const c = format[i];
      const spec = format[i + 1];
      if (c !== "%" || spec === undefined) {
        buffer += c;
        continue;
      }
      if (spec === "%") {
        buffer += "%";
        i++;
        continue;
      }
      if (!"sdifoOc".includes(spec)) {
        buffer += c;
        continue;
      }
      i++;
      if (spec === "c") {
        flush();
        const arg = rest.shift();
        style = arg ? parseStyle(asText(arg)) : undefined;
        continue;
      }
      const arg = rest.shift();
      if (!arg) {
        buffer += `%${spec}`;
        continue;
      }
      if (spec === "s") buffer += asText(arg);
      else if (spec === "d" || spec === "i") buffer += arg.type === "number" ? String(Math.trunc(Number(arg.value))) : "NaN";
      else if (spec === "f") buffer += arg.type === "number" ? String(arg.value) : "NaN";
      else {
        flush();
        out.push(<ObjectTree key={`o${key++}`} obj={arg} session={session} />);
      }
    }
    flush();
  }
  rest.forEach((arg, i) => {
    out.push(
      <span key={`a${i}`} className={s.consoleArg}>
        {arg.objectId && arg.subtype !== "null" ? (
          <ObjectTree obj={arg} session={session} quoteStrings={false} />
        ) : (
          <ValueInline obj={arg} session={session} quoteStrings={false} />
        )}
      </span>,
    );
  });
  return out;
}

function TableView({ arg }: { arg: RemoteObject }) {
  const rows = arg.preview?.properties ?? [];
  const columns: string[] = [];
  for (const row of rows) {
    for (const p of row.valuePreview?.properties ?? []) if (!columns.includes(p.name) && columns.length < 20) columns.push(p.name);
  }
  const hasValue = rows.some((r) => !r.valuePreview);
  return (
    <div className={s.tableWrap}>
      <table className={s.consoleTable}>
        <thead>
          <tr>
            <th>(index)</th>
            {columns.map((c) => (
              <th key={c}>{c}</th>
            ))}
            {hasValue && <th>Value</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.name}>
              <td>{row.name}</td>
              {columns.map((c) => {
                const cell = row.valuePreview?.properties.find((p) => p.name === c);
                return <td key={c}>{cell ? (cell.type === "string" ? `"${cell.value}"` : cell.value) : ""}</td>;
              })}
              {hasValue && <td>{row.valuePreview ? "" : row.type === "string" ? `"${row.value}"` : row.value}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function StackView({ stack, session }: { stack: StackTrace; session: DevtoolsSession }) {
  const frames: { label: string; frame: StackTrace["callFrames"][number] }[] = [];
  for (let trace: StackTrace | undefined = stack; trace; trace = trace.parent) {
    if (trace !== stack && trace.description) frames.push({ label: `(${trace.description})`, frame: { functionName: "", scriptId: "", url: "", lineNumber: -1, columnNumber: 0 } });
    for (const frame of trace.callFrames) frames.push({ label: frame.functionName || t("(anonymous)"), frame });
  }
  return (
    <div className={s.stack}>
      {frames.map(({ label, frame }, i) =>
        frame.lineNumber < 0 ? (
          <div key={i} className={s.stackAsync}>
            {label}
          </div>
        ) : (
          <div key={i} className={s.stackFrame}>
            <span>{label}</span>
            <SourceLink session={session} url={frame.url} line={frame.lineNumber} column={frame.columnNumber} scriptId={frame.scriptId} />
          </div>
        ),
      )}
    </div>
  );
}

export function SourceLink({
  session,
  url,
  line,
  column,
  scriptId,
}: {
  session: DevtoolsSession;
  url?: string;
  line?: number;
  column?: number;
  scriptId?: string;
}) {
  if (!url && !scriptId) return null;
  const label = locationLabel(url || (scriptId ? `VM${scriptId}` : ""), line);
  return (
    <button
      type="button"
      className={s.link}
      title={url}
      onClick={(e) => {
        e.stopPropagation();
        session.showLocation(scriptId, url, line ?? 0, column ?? 0);
      }}
    >
      {label}
    </button>
  );
}

const LEVEL_ICON: Record<Level, ReactNode> = {
  verbose: null,
  info: null,
  warning: <AlertTriangle size={12} className={s.iconWarn} />,
  error: <CircleX size={12} className={s.iconError} />,
};

function MessageRow({
  message,
  session,
  collapsed,
  onToggleGroup,
  timestamps,
}: {
  message: ConsoleMessage;
  session: DevtoolsSession;
  collapsed: boolean;
  onToggleGroup: () => void;
  timestamps: boolean;
}) {
  const [stackOpen, setStackOpen] = useState(message.type === "trace");
  const indent = { paddingLeft: 8 + message.groups.length * 14 };
  const time = timestamps ? (
    <span className={s.consoleTime}>{new Date(message.timestamp).toLocaleTimeString(undefined, { hour12: false })}</span>
  ) : null;

  if (message.kind === "input") {
    return (
      <div className={cx(s.consoleRow, s.consoleInput)} style={indent}>
        <ChevronRight size={12} className={s.promptChevron} />
        <span className={s.consoleCode}>{message.text}</span>
      </div>
    );
  }
  if (message.kind === "navigation") {
    return (
      <div className={cx(s.consoleRow, s.consoleNavigation)}>
        <Info size={12} />
        <span>{t("Navigated to {0}", { 0: message.text })}</span>
      </div>
    );
  }
  if (message.type === "clear") {
    return (
      <div className={cx(s.consoleRow, s.consoleNavigation)} style={indent}>
        <span>{t("Console was cleared")}</span>
      </div>
    );
  }

  const isGroup = message.type === "startGroup" || message.type === "startGroupCollapsed";
  const hasStack = Boolean(message.stack?.callFrames.length) && message.kind === "console" && (message.level === "error" || message.level === "warning" || message.type === "trace");

  let body: ReactNode;
  if (message.kind === "result") {
    const value = message.args[0];
    body = message.thrown ? (
      <span className={s.consoleText}>
        {t("Uncaught")} {value.description ?? asText(value)}
      </span>
    ) : (
      <ObjectTree obj={value} session={session} />
    );
  } else if (message.type === "table" && message.args[0]?.preview) {
    body = <TableView arg={message.args[0]} />;
  } else if (message.args.length > 0) {
    body = formatArgs(message.args, session);
  } else {
    body = <span className={s.consoleText}>{message.text}</span>;
  }

  return (
    <div
      className={cx(
        s.consoleRow,
        message.level === "error" && s.consoleError,
        message.level === "warning" && s.consoleWarn,
        message.level === "verbose" && s.consoleVerbose,
      )}
      style={indent}
    >
      {message.kind === "result" ? <span className={s.resultArrow}>←</span> : LEVEL_ICON[message.level] ?? <span className={s.consoleIconSpace} />}
      {message.count > 1 && <span className={s.repeat}>{message.count}</span>}
      <div className={s.consoleBody}>
        {isGroup ? (
          <button type="button" className={s.groupHeader} onClick={onToggleGroup} aria-expanded={!collapsed}>
            <ChevronRight size={11} className={cx(s.objToggle, !collapsed && s.objToggleOpen)} />
            {body}
          </button>
        ) : hasStack ? (
          <>
            <button type="button" className={s.groupHeader} onClick={() => setStackOpen(!stackOpen)} aria-expanded={stackOpen}>
              <ChevronRight size={11} className={cx(s.objToggle, stackOpen && s.objToggleOpen)} />
            </button>
            {body}
          </>
        ) : (
          body
        )}
        {hasStack && stackOpen && message.stack && <StackView stack={message.stack} session={session} />}
      </div>
      <span className={s.consoleMeta}>
        {time}
        <SourceLink session={session} url={message.url} line={message.line} column={message.column} scriptId={message.scriptId} />
      </span>
    </div>
  );
}

function matchesFilter(message: ConsoleMessage, filter: string): boolean {
  const query = filter.trim();
  if (!query) return true;
  const haystack = [
    message.text,
    message.url ?? "",
    ...message.args.map((a) => (a.type === "string" ? String(a.value) : (a.description ?? String(a.value ?? "")))),
  ].join(" ");
  const regex = /^\/(.+)\/([a-z]*)$/.exec(query);
  if (regex) {
    try {
      return new RegExp(regex[1], regex[2]).test(haystack);
    } catch {
      return true;
    }
  }
  return query.split(/\s+/).every((word) =>
    word.startsWith("-") && word.length > 1
      ? !haystack.toLowerCase().includes(word.slice(1).toLowerCase())
      : haystack.toLowerCase().includes(word.toLowerCase()),
  );
}

// ---- the pane ------------------------------------------------------------------

export function ConsolePane({ session, active }: { session: DevtoolsSession; active: boolean }) {
  const model = session.console;
  useSignal(model.changed);
  useSignal(session.contextsChanged);
  const [filter, setFilter] = useState("");
  const [levels, setLevels] = useState<Set<Level>>(() => new Set<Level>(["info", "warning", "error"]));
  const [timestamps, setTimestamps] = useState(false);
  const [toggled, setToggled] = useState<Set<number>>(() => new Set());
  const [contextId, setContextId] = useState<number | "default">("default");
  const listRef = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);

  const groupCollapsed = (id: number) => {
    const message = model.messages.find((m) => m.id === id);
    const initially = Boolean(message?.groupCollapsed);
    return toggled.has(id) ? !initially : initially;
  };

  const visible = model.messages.filter(
    (m) =>
      (m.kind === "input" || m.kind === "result" || m.kind === "navigation" || levels.has(m.level)) &&
      matchesFilter(m, filter) &&
      !m.groups.some((g) => groupCollapsed(g)),
  );
  const hidden = model.messages.length - visible.length;

  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });

  const contexts = [...session.contexts.values()];
  const mainId = session.mainContextId();
  const evalContext = contextId === "default" ? mainId : contextId;

  return (
    <div className={s.console}>
      <Toolbar>
        <ToolButton icon={Ban} title={t("Clear console (Ctrl+L)")} onClick={() => model.clear()} />
        {contexts.length > 1 && (
          <Select
            title={t("JavaScript context")}
            value={contextId}
            onChange={setContextId}
            options={[
              { value: "default" as const, label: N_("top") },
              ...contexts
                .filter((c) => c.id !== mainId)
                .map((c) => ({ value: c.id, label: c.name || c.origin || String(c.id) })),
            ]}
          />
        )}
        <Filter value={filter} onChange={setFilter} placeholder={t("Filter")} />
        <ToolSep />
        {LEVELS.map((level) => (
          <button
            key={level.id}
            type="button"
            className={cx(s.chip, levels.has(level.id) && s.chipActive)}
            aria-pressed={levels.has(level.id)}
            onClick={() =>
              setLevels((prev) => {
                const next = new Set(prev);
                if (next.has(level.id)) next.delete(level.id);
                else next.add(level.id);
                return next;
              })
            }
          >
            {t(level.label)}
          </button>
        ))}
        <ToolSep />
        <Check
          label={t("Preserve log")}
          checked={model.preserveLog}
          onChange={(v) => model.setPreserveLog(v)}
        />
        <Check label={t("Timestamps")} checked={timestamps} onChange={setTimestamps} />
        {hidden > 0 && <span className={s.hiddenCount}>{t("{0} hidden", { 0: hidden })}</span>}
      </Toolbar>
      <div
        ref={listRef}
        className={s.consoleList}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 8;
        }}
      >
        {visible.map((m) => (
          <MessageRow
            key={m.id}
            message={m}
            session={session}
            timestamps={timestamps}
            collapsed={groupCollapsed(m.id)}
            onToggleGroup={() =>
              setToggled((prev) => {
                const next = new Set(prev);
                if (next.has(m.id)) next.delete(m.id);
                else next.add(m.id);
                return next;
              })
            }
          />
        ))}
        <Prompt
          session={session}
          contextId={evalContext}
          active={active}
          onRan={() => {
            stick.current = true;
          }}
        />
      </div>
    </div>
  );
}

// ---- the prompt ------------------------------------------------------------------

function Prompt({
  session,
  contextId,
  active,
  onRan,
}: {
  session: DevtoolsSession;
  contextId: number | undefined;
  active: boolean;
  onRan: () => void;
}) {
  const [input, setInput] = useState("");
  const [history, setHistory] = useState<string[]>(loadHistory);
  const [historyAt, setHistoryAt] = useState(-1);
  const [preview, setPreview] = useState<RemoteObject | null>(null);
  const [suggestions, setSuggestions] = useState<{ items: string[]; partial: string; index: number } | null>(null);
  const area = useRef<HTMLTextAreaElement | null>(null);
  const globals = useRef<{ context: number | undefined; names: string[] } | null>(null);

  useEffect(() => {
    if (active) area.current?.focus({ preventScroll: true });
  }, [active]);

  // Eager evaluation: the result shown under the prompt while typing, from
  // a run the page refuses if it would change anything.
  useEffect(() => {
    const code = input.trim();
    if (!code || code.length > 2000) {
      setPreview(null);
      return;
    }
    let live = true;
    const timer = window.setTimeout(async () => {
      try {
        const r: EvaluateResult = await session.cdp.send("Runtime.evaluate", {
          expression: code,
          contextId,
          throwOnSideEffect: true,
          timeout: 500,
          silent: true,
          generatePreview: true,
          includeCommandLineAPI: true,
          replMode: true,
          objectGroup: "preview",
        });
        if (!live) return;
        const r0 = r.result;
        const plain = /^(["'`\d-]|true$|false$|null$|undefined$)/.test(code) && !r0.objectId;
        setPreview(r.exceptionDetails || r0.type === "undefined" || plain ? null : r0);
      } catch {
        if (live) setPreview(null);
      }
    }, 150);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [input, contextId, session]);

  async function complete(text: string, caret: number) {
    const before = text.slice(0, caret);
    const match = /((?:[\w$]+(?:\(\))?(?:\.|\?\.))*)([\w$]*)$/.exec(before);
    if (!match || (match[1] === "" && match[2] === "")) {
      setSuggestions(null);
      return;
    }
    const target = match[1].replace(/\??\.$/, "");
    const partial = match[2];
    let names: string[] = [];
    try {
      if (!target) {
        if (!globals.current || globals.current.context !== contextId) {
          const { result } = await session.cdp.send("Runtime.evaluate", {
            expression:
              "(function(){var s=new Set();for(var o=globalThis;o;o=Object.getPrototypeOf(o))Object.getOwnPropertyNames(o).forEach(function(n){s.add(n)});return Array.from(s)})()",
            contextId,
            returnByValue: true,
            silent: true,
          });
          globals.current = { context: contextId, names: (result.value as string[]) ?? [] };
        }
        names = [...globals.current.names, ...COMMAND_LINE_API, ...JS_WORDS];
      } else {
        const { result, exceptionDetails } = await session.cdp.send("Runtime.evaluate", {
          expression: `(function(o){var s=new Set();for(var p=Object(o);p&&s.size<3000;p=Object.getPrototypeOf(p))Object.getOwnPropertyNames(p).forEach(function(n){s.add(n)});return Array.from(s)})(${target})`,
          contextId,
          returnByValue: true,
          silent: true,
          throwOnSideEffect: true,
          timeout: 300,
          includeCommandLineAPI: true,
          replMode: true,
        });
        if (exceptionDetails) {
          setSuggestions(null);
          return;
        }
        names = ((result.value as string[]) ?? []).filter((n) => /^[A-Za-z_$][\w$]*$/.test(n));
      }
    } catch {
      setSuggestions(null);
      return;
    }
    const lower = partial.toLowerCase();
    const items = [...new Set(names)]
      .filter((n) => n !== partial && n.toLowerCase().startsWith(lower))
      .sort((a, b) => Number(!a.startsWith(partial)) - Number(!b.startsWith(partial)) || a.localeCompare(b))
      .slice(0, 40);
    setSuggestions(items.length > 0 && partial.length > 0 ? { items, partial, index: 0 } : items.length > 0 && target ? { items, partial, index: 0 } : null);
  }

  function accept(item: string) {
    const el = area.current;
    if (!el || !suggestions) return;
    const caret = el.selectionStart;
    const next = input.slice(0, caret - suggestions.partial.length) + item + input.slice(caret);
    setInput(next);
    setSuggestions(null);
    const at = caret - suggestions.partial.length + item.length;
    requestAnimationFrame(() => el.setSelectionRange(at, at));
  }

  async function run() {
    const code = input;
    if (!code.trim()) return;
    const nextHistory = [...history.filter((h) => h !== code), code];
    setHistory(nextHistory);
    saveHistory(nextHistory);
    setHistoryAt(-1);
    setInput("");
    setPreview(null);
    setSuggestions(null);
    session.console.addInput(code);
    onRan();
    try {
      const r: EvaluateResult = await session.cdp.send("Runtime.evaluate", {
        expression: code,
        contextId,
        objectGroup: "console",
        includeCommandLineAPI: true,
        silent: false,
        generatePreview: true,
        userGesture: true,
        awaitPromise: false,
        replMode: true,
        allowUnsafeEvalBlockedByCSP: true,
      });
      session.console.addResult(r.exceptionDetails?.exception ?? r.result, Boolean(r.exceptionDetails), r.exceptionDetails);
    } catch (e) {
      session.console.addResult({ type: "string", value: String(e) }, true);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    const el = e.currentTarget;
    if (suggestions) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const delta = e.key === "ArrowDown" ? 1 : -1;
        setSuggestions({ ...suggestions, index: (suggestions.index + delta + suggestions.items.length) % suggestions.items.length });
        return;
      }
      if (e.key === "Tab" || (e.key === "ArrowRight" && el.selectionStart === input.length)) {
        e.preventDefault();
        accept(suggestions.items[suggestions.index]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setSuggestions(null);
        return;
      }
    }
    if (e.key === "l" && e.ctrlKey) {
      e.preventDefault();
      session.console.clear();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void run();
      return;
    }
    const caretStart = el.selectionStart;
    const caretEnd = el.selectionEnd;
    if (e.key === "ArrowUp" && history.length > 0 && !input.slice(0, caretStart).includes("\n")) {
      e.preventDefault();
      const at = historyAt < 0 ? history.length - 1 : Math.max(0, historyAt - 1);
      setHistoryAt(at);
      setInput(history[at]);
    } else if (e.key === "ArrowDown" && historyAt >= 0 && !input.slice(caretEnd).includes("\n")) {
      e.preventDefault();
      const at = historyAt + 1;
      if (at >= history.length) {
        setHistoryAt(-1);
        setInput("");
      } else {
        setHistoryAt(at);
        setInput(history[at]);
      }
    }
  }

  const lines = useMemo(() => Math.min(10, input.split("\n").length), [input]);

  return (
    <div className={s.prompt}>
      <div className={s.promptLine}>
        <ChevronRight size={13} className={s.promptChevron} />
        <div className={s.promptBox}>
          <textarea
            ref={area}
            className={s.promptInput}
            rows={lines}
            value={input}
            spellCheck={false}
            aria-label={t("Run JavaScript in this page…")}
            onChange={(e) => {
              setInput(e.target.value);
              setHistoryAt(-1);
              void complete(e.target.value, e.target.selectionStart);
            }}
            onKeyDown={onKeyDown}
            onBlur={() => setSuggestions(null)}
          />
          {suggestions && (
            <div className={s.suggest} role="listbox">
              {suggestions.items.map((item, i) => (
                <button
                  key={item}
                  type="button"
                  role="option"
                  aria-selected={i === suggestions.index}
                  className={cx(s.suggestItem, i === suggestions.index && s.suggestItemActive)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    accept(item);
                  }}
                >
                  <b>{item.slice(0, suggestions.partial.length)}</b>
                  {item.slice(suggestions.partial.length)}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      {preview && (
        <div className={s.eager}>
          <ValueInline obj={preview} session={session} />
        </div>
      )}
    </div>
  );
}
