import { KeyboardEvent, ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ArrowRightToLine,
  ArrowUpFromLine,
  Braces,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleSlash,
  FileCode2,
  FileImage,
  FileText,
  Folder,
  PanelLeft,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  StepForward,
  Trash2,
  X,
} from "lucide-react";
import { t, N_ } from "../../i18n";
import { useSignal } from "./cdp";
import { CodeView, type GutterMark } from "./CodeView";
import { EVENT_BREAKPOINTS, type Breakpoint, type SearchMatch, type UISource } from "./debuggerModel";
import { locationLabel, urlName } from "./format";
import { ObjectTree } from "./ObjectView";
import { formattedLineOf, LineIndex, looksMinified, prettyPrint, type Pretty } from "./prettyPrint";
import type { RemoteObject } from "./protocol";
import type { DevtoolsSession } from "./session";
import { Check, cx, Empty, Select, Split, ToolButton, Toolbar, ToolSep, useMenu, useSize } from "./ui";
import s from "./DevTools.module.css";

// ---- the navigator ---------------------------------------------------------------

interface TreeNode {
  key: string;
  name: string;
  children: Map<string, TreeNode>;
  source?: UISource;
}

function groupOf(url: string): { group: string; path: string[] } {
  const scheme = /^([a-z][\w+.-]*):\/\/([^/]*)(.*)$/i.exec(url);
  if (scheme) {
    const [, protocol, host, rest] = scheme;
    const group = protocol === "http" || protocol === "https" ? host : `${protocol}://${host}`;
    const path = rest.split(/[?#]/)[0].split("/").filter((p) => p && p !== ".");
    const query = rest.includes("?") ? rest.slice(rest.indexOf("?")) : "";
    if (path.length === 0) path.push(`(index)${query}`);
    else path[path.length - 1] += query;
    return { group: group || "(no domain)", path };
  }
  return { group: t("(no domain)"), path: [url] };
}

function buildTree(sources: UISource[]): TreeNode {
  const root: TreeNode = { key: "", name: "", children: new Map() };
  for (const source of sources) {
    if (source.url.startsWith("data:") || source.url === "about:blank") continue;
    const { group, path } = groupOf(source.url);
    let node = root;
    for (const part of [group, ...path.slice(0, -1)]) {
      const key = `${node.key}/${part}`;
      let next = node.children.get(part);
      if (!next) {
        next = { key, name: part, children: new Map() };
        node.children.set(part, next);
      }
      node = next;
    }
    const name = path[path.length - 1];
    node.children.set(`\u0000${name}`, { key: `${node.key}/\u0000${name}`, name, children: new Map(), source });
  }
  return root;
}

function sortedChildren(node: TreeNode): TreeNode[] {
  return [...node.children.values()].sort((a, b) => {
    const folderA = !a.source;
    const folderB = !b.source;
    if (folderA !== folderB) return folderA ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

function FileIcon({ source }: { source: UISource }) {
  if (source.resourceType === "Image") return <FileImage size={13} className={s.iconImage} />;
  if (source.language === "js") return <FileCode2 size={13} className={s.iconScript} />;
  if (source.language === "css") return <FileCode2 size={13} className={s.iconStyle} />;
  if (source.language === "html") return <FileText size={13} className={s.iconDoc} />;
  return <FileText size={13} className={s.dim} />;
}

function Navigator({
  session,
  openSource,
  current,
}: {
  session: DevtoolsSession;
  openSource: (id: string, line?: number) => void;
  current: string | null;
}) {
  useSignal(session.debugger.changed);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [mode, setMode] = useState<"page" | "search">("page");
  const sources = [...session.debugger.sources.values()];
  const tree = useMemo(() => buildTree(sources), [sources.length]); // eslint-disable-line react-hooks/exhaustive-deps
  let pageHost = "";
  try {
    pageHost = new URL(session.url).host;
  } catch {
    /* not a web page */
  }
  const isOpen = (node: TreeNode, depth: number) => expanded.has(node.key) !== (depth === 0 && node.name === pageHost);

  const render = (node: TreeNode, depth: number): ReactNode => {
    if (node.source) {
      const source = node.source;
      return (
        <button
          key={node.key}
          type="button"
          className={cx(s.navItem, current === source.id && s.navItemActive)}
          style={{ paddingLeft: 8 + depth * 12 }}
          title={source.url}
          onClick={() => openSource(source.id)}
        >
          <FileIcon source={source} />
          <span className={s.navLabel}>{node.name}</span>
        </button>
      );
    }
    const open = isOpen(node, depth);
    return (
      <div key={node.key}>
        <button
          type="button"
          className={s.navItem}
          style={{ paddingLeft: 8 + depth * 12 }}
          aria-expanded={open}
          onClick={() =>
            setExpanded((prev) => {
              const next = new Set(prev);
              if (next.has(node.key)) next.delete(node.key);
              else next.add(node.key);
              return next;
            })
          }
        >
          <ChevronRight size={11} className={cx(s.objToggle, open && s.objToggleOpen)} />
          <Folder size={13} className={depth === 0 ? s.iconOrigin : s.iconFolder} />
          <span className={s.navLabel}>{node.name}</span>
        </button>
        {open && sortedChildren(node).map((child) => render(child, depth + 1))}
      </div>
    );
  };

  return (
    <div className={s.navigator}>
      <div className={s.navTabs}>
        <button type="button" className={cx(s.subTab, mode === "page" && s.subTabActive)} onClick={() => setMode("page")}>
          {t("Page")}
        </button>
        <button type="button" className={cx(s.subTab, mode === "search" && s.subTabActive)} onClick={() => setMode("search")}>
          {t("Search")}
        </button>
      </div>
      {mode === "page" ? (
        <div className={s.navTree}>{sortedChildren(tree).map((node) => render(node, 0))}</div>
      ) : (
        <SearchAll session={session} openSource={openSource} />
      )}
    </div>
  );
}

function SearchAll({ session, openSource }: { session: DevtoolsSession; openSource: (id: string, line?: number) => void }) {
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [regex, setRegex] = useState(false);
  const [results, setResults] = useState<SearchMatch[] | null>(null);
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    setResults(await session.debugger.search(query, caseSensitive, regex));
    setBusy(false);
  }
  const grouped = new Map<string, SearchMatch[]>();
  for (const r of results ?? []) grouped.set(r.sourceId, [...(grouped.get(r.sourceId) ?? []), r]);
  return (
    <div className={s.searchAll}>
      <div className={s.searchBar}>
        <Search size={12} className={s.filterIcon} />
        <input
          className={s.filterInput}
          value={query}
          autoFocus
          placeholder={t("Search all sources")}
          aria-label={t("Search all sources")}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void run()}
        />
      </div>
      <div className={s.searchOptions}>
        <Check label="Aa" title={t("Match case")} checked={caseSensitive} onChange={setCaseSensitive} />
        <Check label=".*" title={t("Use regular expression")} checked={regex} onChange={setRegex} />
      </div>
      <div className={s.navTree}>
        {busy && <Empty>{t("Searching…")}</Empty>}
        {!busy && results?.length === 0 && <Empty>{t("No matches found.")}</Empty>}
        {!busy &&
          [...grouped.entries()].map(([sourceId, matches]) => (
            <div key={sourceId}>
              <div className={s.searchFile} title={sourceId}>
                {urlName(sourceId)} <span className={s.dim}>({matches.length})</span>
              </div>
              {matches.slice(0, 100).map((m, i) => (
                <button key={i} type="button" className={s.searchHit} onClick={() => openSource(sourceId, m.line)}>
                  <span className={s.dim}>{m.line + 1}</span> {m.text.trim()}
                </button>
              ))}
            </div>
          ))}
      </div>
    </div>
  );
}

// ---- the editor ---------------------------------------------------------------------

interface OpenFile {
  id: string;
  pretty: boolean;
}

function useContent(session: DevtoolsSession, source: UISource | undefined) {
  const [state, setState] = useState<{ id: string; text: string; error?: string } | null>(null);
  useEffect(() => {
    if (!source) return;
    let live = true;
    if (source.resourceType === "Image" || source.resourceType === "Font") {
      setState({ id: source.id, text: "" });
      return;
    }
    setState(null);
    session.debugger
      .content(source)
      .then((text) => live && setState({ id: source.id, text }))
      .catch((e) => live && setState({ id: source.id, text: "", error: String(e) }));
    return () => {
      live = false;
    };
  }, [session, source]);
  return state && source && state.id === source.id ? state : null;
}

function Editor({
  session,
  file,
  setPretty,
  reveal,
}: {
  session: DevtoolsSession;
  file: OpenFile;
  setPretty: (on: boolean) => void;
  reveal: { line: number; seq: number } | null;
}) {
  const dbg = session.debugger;
  useSignal(dbg.changed);
  useSignal(dbg.pauseChanged);
  const source = dbg.sources.get(file.id);
  const content = useContent(session, source);
  const [finding, setFinding] = useState(false);
  const [find, setFind] = useState("");
  const [findAt, setFindAt] = useState(0);
  const [editingBp, setEditingBp] = useState<{ line: number; column?: number; logpoint: boolean; existing?: Breakpoint } | null>(null);
  const [revealLine, setRevealLine] = useState<{ line: number; seq: number } | null>(null);
  const [openMenu, menu] = useMenu();

  const original = content?.text ?? "";
  const pretty: Pretty | null = useMemo(
    () => (file.pretty && source ? prettyPrint(original, source.language) : null),
    [file.pretty, original, source],
  );
  const index = useMemo(() => new LineIndex(original), [original]);
  const text = pretty?.text ?? original;

  const toDisplay = (line: number, column = 0) => (pretty ? formattedLineOf(pretty, index.offset(line, column)) : line);
  const toSource = (displayLine: number) => {
    if (!pretty) return { line: displayLine, column: undefined as number | undefined };
    const pos = index.position(pretty.lineOffsets[displayLine] ?? 0);
    return { line: pos.line, column: pos.column };
  };

  // A reveal (a console link, a search hit) is given in source lines.
  useEffect(() => {
    if (reveal) setRevealLine({ line: toDisplay(reveal.line), seq: reveal.seq });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal, pretty]);

  const marks = useMemo(() => {
    const map = new Map<number, GutterMark>();
    for (const b of dbg.breakpointsOf(file.id)) {
      map.set(toDisplay(b.line, b.column ?? 0), { enabled: b.enabled, condition: Boolean(b.condition) && !b.logpoint, logpoint: b.logpoint });
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dbg.breakpoints, file.id, pretty, index]);

  const frame = dbg.paused?.callFrames[dbg.selectedFrame];
  const pausedAt = frame ? dbg.uiLocation(frame.location.scriptId, frame.url, frame.location.lineNumber, frame.location.columnNumber ?? 0) : null;
  const executionLine = pausedAt && pausedAt.sourceId === file.id ? toDisplay(pausedAt.line, pausedAt.column) : undefined;

  const findPattern = useMemo(() => {
    if (!find) return null;
    try {
      return new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    } catch {
      return null;
    }
  }, [find]);
  const findLines = useMemo(() => {
    if (!findPattern) return [];
    const lines = text.split("\n");
    const hits: number[] = [];
    lines.forEach((line, i) => findPattern.test(line) && hits.push(i));
    return hits;
  }, [findPattern, text]);

  if (!source) return <Empty>{t("This file is no longer loaded.")}</Empty>;
  if (!content) return <Empty>{t("Loading…")}</Empty>;
  if (content.error) return <Empty>{content.error}</Empty>;
  if (source.resourceType === "Image") {
    return (
      <div className={s.imagePreview}>
        <img src={source.url} alt={urlName(source.url)} />
      </div>
    );
  }
  if (source.resourceType === "Font") return <Empty>{t("Fonts are not shown as text.")}</Empty>;

  const canBreak = source.language === "js" || (source.language === "html" && source.scriptIds.length > 0) || source.kind === "mapped" || source.kind === "eval";
  const mappedLines = source.mapped ? source.mapped.map.mappedLines(source.mapped.index) : null;

  function gutterMenu(displayLine: number, e: React.MouseEvent) {
    const { line, column } = toSource(displayLine);
    const existing = dbg.breakpointsOf(file.id).find((b) => b.line === line);
    openMenu(e, existing
      ? [
          { label: t("Edit breakpoint…"), onClick: () => setEditingBp({ line, column, logpoint: existing.logpoint, existing }) },
          { label: existing.enabled ? t("Disable breakpoint") : t("Enable breakpoint"), onClick: () => void dbg.setBreakpointEnabled(existing, !existing.enabled) },
          { label: t("Remove breakpoint"), onClick: () => void dbg.removeBreakpoint(existing) },
        ]
      : [
          { label: t("Add breakpoint"), onClick: () => void dbg.addBreakpoint({ sourceId: file.id, line, column, condition: "", logpoint: false }) },
          { label: t("Add conditional breakpoint…"), onClick: () => setEditingBp({ line, column, logpoint: false }) },
          { label: t("Add logpoint…"), onClick: () => setEditingBp({ line, column, logpoint: true }) },
          ...(dbg.paused
            ? [
                { separator: true },
                {
                  label: t("Continue to here"),
                  onClick: () => {
                    const script = source!.scriptIds[0];
                    if (script) session.cdp.fire("Debugger.continueToLocation", { location: { scriptId: script, lineNumber: line, columnNumber: column } });
                  },
                },
              ]
            : []),
        ]);
  }

  function step(delta: number) {
    if (findLines.length === 0) return;
    const at = (findAt + delta + findLines.length) % findLines.length;
    setFindAt(at);
    setRevealLine({ line: findLines[at], seq: Date.now() });
  }

  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      className={s.editor}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f" && !e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          setFinding(true);
        }
      }}
    >
      {!file.pretty && (source.language === "js" || source.language === "css") && looksMinified(original) && (
        <div className={s.notice}>
          {t("This file looks minified.")}
          <button type="button" className={s.textButton} onClick={() => setPretty(true)}>
            {t("Pretty print")}
          </button>
        </div>
      )}
      {finding && (
        <div className={s.searchBar}>
          <Search size={12} className={s.filterIcon} />
          <input
            className={s.filterInput}
            autoFocus
            value={find}
            placeholder={t("Find in file")}
            aria-label={t("Find in file")}
            onChange={(e) => {
              setFind(e.target.value);
              setFindAt(-1);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") step(e.shiftKey ? -1 : 1);
              if (e.key === "Escape") setFinding(false);
            }}
          />
          <span className={s.dim}>{findLines.length ? `${Math.max(findAt, 0) + 1} / ${findLines.length}` : find ? "0" : ""}</span>
          <ToolButton icon={ChevronUp} title={t("Previous")} onClick={() => step(-1)} />
          <ToolButton icon={ChevronDown} title={t("Next")} onClick={() => step(1)} />
          <ToolButton icon={X} title={t("Close")} onClick={() => setFinding(false)} />
        </div>
      )}
      {editingBp && (
        <div className={s.bpEditor}>
          <span>
            {t("Line {0}:", { 0: editingBp.line + 1 })} {editingBp.logpoint ? t("Logpoint") : t("Condition")}
          </span>
          <input
            className={s.filterInput}
            autoFocus
            defaultValue={editingBp.existing?.condition ?? ""}
            placeholder={editingBp.logpoint ? t("Log message, e.g. 'x is', x") : t("Expression that must be true to pause")}
            aria-label={editingBp.logpoint ? t("Logpoint") : t("Condition")}
            onKeyDown={(e) => {
              if (e.key === "Escape") setEditingBp(null);
              if (e.key === "Enter") {
                const value = e.currentTarget.value;
                if (editingBp.existing) void dbg.editBreakpoint(editingBp.existing, value, editingBp.logpoint);
                else void dbg.addBreakpoint({ sourceId: file.id, line: editingBp.line, column: editingBp.column, condition: value, logpoint: editingBp.logpoint });
                setEditingBp(null);
              }
            }}
          />
          <ToolButton icon={X} title={t("Cancel")} onClick={() => setEditingBp(null)} />
        </div>
      )}
      <CodeView
        text={text}
        language={source.language}
        marks={marks}
        executionLine={executionLine}
        reveal={revealLine ?? (executionLine !== undefined ? { line: executionLine, seq: dbg.paused ? 1 : 0 } : null)}
        search={finding ? findPattern : null}
        dimLines={mappedLines ? (line) => !mappedLines.has(line) : undefined}
        onGutterClick={
          canBreak
            ? (displayLine, e) => {
                const { line, column } = toSource(displayLine);
                if (e.shiftKey) setEditingBp({ line, column, logpoint: false });
                else void dbg.toggleBreakpoint(file.id, line, column);
              }
            : undefined
        }
        onGutterContextMenu={canBreak ? gutterMenu : undefined}
      />
      <div className={s.codeFooter}>
        {(source.language === "js" || source.language === "css" || source.language === "json") && (
          <ToolButton icon={Braces} title={t("Pretty print")} active={file.pretty} onClick={() => setPretty(!file.pretty)} />
        )}
        {source.mapped && (
          <span className={s.dim}>
            {t("(source mapped from {0})", { 0: urlName(source.mapped.generatedUrl) })}
          </span>
        )}
        <span className={s.footerUrl} title={source.url}>
          {source.url}
        </span>
      </div>
      {menu}
    </div>
  );
}

// ---- the debugger sidebar -----------------------------------------------------------------

function Section({ title, children, open = true, actions }: { title: string; children: ReactNode; open?: boolean; actions?: ReactNode }) {
  return (
    <details className={s.dbgSection} open={open}>
      <summary className={s.dbgSectionTitle}>
        <span>{title}</span>
        {actions && (
          // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
          <span className={s.dbgSectionActions} onClick={(e) => e.preventDefault()}>
            {actions}
          </span>
        )}
      </summary>
      <div className={s.dbgSectionBody}>{children}</div>
    </details>
  );
}

const SCOPE_NAMES: Record<string, string> = {
  local: N_("Local"),
  closure: N_("Closure"),
  block: N_("Block"),
  script: N_("Script"),
  global: N_("Global"),
  with: N_("With Block"),
  catch: N_("Catch"),
  module: N_("Module"),
  eval: N_("Eval"),
  wasmExpressionStack: N_("Expression"),
};

function WatchSection({ session }: { session: DevtoolsSession }) {
  const dbg = session.debugger;
  useSignal(dbg.pauseChanged);
  const [values, setValues] = useState<Record<string, { value?: RemoteObject; error?: string }>>({});
  const [adding, setAdding] = useState(false);
  const [nonce, setNonce] = useState(0);
  const pauseVersion = useSignal(dbg.pauseChanged);

  useEffect(() => {
    let live = true;
    void Promise.all(
      dbg.watches.map(async (expression) => {
        try {
          const r = await dbg.evaluate(expression, true);
          return [expression, r.exceptionDetails ? { error: r.exceptionDetails.exception?.description ?? r.exceptionDetails.text } : { value: r.result }] as const;
        } catch (e) {
          return [expression, { error: String(e) }] as const;
        }
      }),
    ).then((entries) => live && setValues(Object.fromEntries(entries)));
    return () => {
      live = false;
    };
  }, [dbg, dbg.watches, pauseVersion, nonce]);

  return (
    <Section
      title={t("Watch")}
      actions={
        <>
          <ToolButton icon={Plus} title={t("Add watch expression")} onClick={() => setAdding(true)} />
          <ToolButton icon={RefreshCw} title={t("Refresh")} onClick={() => setNonce((n) => n + 1)} />
        </>
      }
    >
      {dbg.watches.length === 0 && !adding && <div className={s.dbgEmpty}>{t("No watch expressions")}</div>}
      {dbg.watches.map((expression) => {
        const v = values[expression];
        return (
          <div key={expression} className={s.watchRow}>
            {v?.value ? (
              <ObjectTree obj={v.value} name={expression} session={session} />
            ) : (
              <div className={s.objRow}>
                <span className={s.objToggleSpace} />
                <span className={s.objKey}>{expression}</span>:&nbsp;<span className={s.dim}>{v?.error ?? t("<not available>")}</span>
              </div>
            )}
            <button type="button" className={s.rowRemove} title={t("Remove")} onClick={() => dbg.setWatches(dbg.watches.filter((w) => w !== expression))}>
              <X size={11} />
            </button>
          </div>
        );
      })}
      {adding && (
        <input
          className={s.inlineInput}
          autoFocus
          aria-label={t("Add watch expression")}
          onBlur={() => setAdding(false)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setAdding(false);
            if (e.key === "Enter") {
              const value = e.currentTarget.value.trim();
              if (value) dbg.setWatches([...dbg.watches, value]);
              setAdding(false);
            }
          }}
        />
      )}
    </Section>
  );
}

function DebuggerSidebar({ session, openSource }: { session: DevtoolsSession; openSource: (id: string, line?: number) => void }) {
  const dbg = session.debugger;
  useSignal(dbg.changed);
  useSignal(dbg.pauseChanged);
  const [xhrDraft, setXhrDraft] = useState<string | null>(null);
  const paused = dbg.paused;
  const frame = paused?.callFrames[dbg.selectedFrame];

  const reasonText: Record<string, string> = {
    exception: t("Paused on exception"),
    promiseRejection: t("Paused on promise rejection"),
    DOM: t("Paused on DOM breakpoint"),
    XHR: t("Paused on XHR or fetch"),
    EventListener: t("Paused on event listener"),
    debugCommand: t("Paused on debugged function"),
    assert: t("Paused on assertion"),
    instrumentation: t("Paused on event listener"),
  };
  const reason = paused
    ? paused.hitBreakpoints?.length
      ? t("Paused on breakpoint")
      : (reasonText[paused.reason] ?? t("Debugger paused"))
    : null;

  const bySource = new Map<string, Breakpoint[]>();
  for (const b of dbg.breakpoints) bySource.set(b.sourceId, [...(bySource.get(b.sourceId) ?? []), b]);

  return (
    <div className={s.dbgSidebar}>
      <Toolbar>
        {paused ? (
          <ToolButton icon={Play} title={t("Resume script execution (F8)")} onClick={() => dbg.resume()} />
        ) : (
          <ToolButton icon={Pause} title={t("Pause script execution (F8)")} onClick={() => dbg.pause()} />
        )}
        <ToolButton icon={StepForward} title={t("Step over next function call (F10)")} disabled={!paused} onClick={() => dbg.stepOver()} />
        <ToolButton icon={ArrowDownToLine} title={t("Step into next function call (F11)")} disabled={!paused} onClick={() => dbg.stepInto()} />
        <ToolButton icon={ArrowUpFromLine} title={t("Step out of current function (Shift+F11)")} disabled={!paused} onClick={() => dbg.stepOut()} />
        <ToolButton icon={ArrowRightToLine} title={t("Step (F9)")} disabled={!paused} onClick={() => session.cdp.fire("Debugger.stepInto")} />
        <ToolSep />
        <ToolButton icon={CircleSlash} title={dbg.active ? t("Deactivate breakpoints") : t("Activate breakpoints")} active={!dbg.active} onClick={() => dbg.setActive(!dbg.active)} />
        <Select
          title={t("Pause on exceptions")}
          value={dbg.pauseOnExceptions}
          onChange={(v) => dbg.setPauseOnExceptions(v)}
          options={[
            { value: "none", label: t("Don't pause on exceptions") },
            { value: "uncaught", label: t("Pause on uncaught exceptions") },
            { value: "all", label: t("Pause on all exceptions") },
          ]}
        />
      </Toolbar>
      <div className={s.dbgScroll}>
        {reason && (
          <div className={s.pausedBanner}>
            {reason}
            {paused?.reason === "exception" && paused.data?.description && <div className={s.pausedDetail}>{String(paused.data.description).split("\n")[0]}</div>}
          </div>
        )}
        <WatchSection session={session} />
        <Section
          title={t("Breakpoints")}
          actions={dbg.breakpoints.length > 0 && <ToolButton icon={Trash2} title={t("Remove all breakpoints")} onClick={() => void dbg.removeAllBreakpoints()} />}
        >
          {dbg.breakpoints.length === 0 && <div className={s.dbgEmpty}>{t("No breakpoints")}</div>}
          {[...bySource.entries()].map(([sourceId, list]) => (
            <div key={sourceId}>
              <div className={s.bpFile} title={sourceId}>
                {urlName(sourceId)}
              </div>
              {list
                .sort((a, b) => a.line - b.line)
                .map((b) => (
                  <div key={b.key} className={cx(s.bpRow, paused?.hitBreakpoints?.includes(b.cdpId ?? "") && s.bpHit)}>
                    <input type="checkbox" checked={b.enabled} aria-label={t("Enabled")} onChange={(e) => void dbg.setBreakpointEnabled(b, e.target.checked)} />
                    <button type="button" className={s.bpLabel} onClick={() => openSource(sourceId, b.line)}>
                      {t("Line {0}", { 0: b.line + 1 })}
                      {b.condition && <span className={b.logpoint ? s.bpLog : s.bpCond}> {b.logpoint ? `log: ${b.condition}` : `if ${b.condition}`}</span>}
                    </button>
                    <button type="button" className={s.rowRemove} title={t("Remove breakpoint")} onClick={() => void dbg.removeBreakpoint(b)}>
                      <X size={11} />
                    </button>
                  </div>
                ))}
            </div>
          ))}
        </Section>
        <Section title={t("Scope")}>
          {!frame && <div className={s.dbgEmpty}>{t("Not paused")}</div>}
          {frame && (
            <>
              {frame.returnValue && <ObjectTree obj={frame.returnValue} name={t("Return value")} session={session} />}
              {frame.scopeChain.map((scope, i) => {
                const label = `${t(SCOPE_NAMES[scope.type] ?? scope.type)}${scope.name ? ` (${scope.name})` : ""}`;
                if (scope.type === "local" && frame.this.type !== "undefined") {
                  return (
                    <div key={i}>
                      <ObjectTree obj={{ ...scope.object, description: "" }} name={label} session={session} open />
                      <div className={s.thisRow}>
                        <ObjectTree obj={frame.this} name="this" session={session} />
                      </div>
                    </div>
                  );
                }
                return <ObjectTree key={i} obj={{ ...scope.object, description: "" }} name={label} session={session} open={scope.type === "local"} />;
              })}
            </>
          )}
        </Section>
        <Section title={t("Call Stack")}>
          {!paused && <div className={s.dbgEmpty}>{t("Not paused")}</div>}
          {paused?.callFrames.map((f, i) => {
            const script = dbg.scripts.get(f.location.scriptId);
            return (
              <button
                key={f.callFrameId}
                type="button"
                className={cx(s.frameRow, i === dbg.selectedFrame && s.frameRowActive)}
                onClick={() => {
                  dbg.selectFrame(i);
                  session.showLocation(f.location.scriptId, f.url, f.location.lineNumber, f.location.columnNumber);
                }}
              >
                <span>{f.functionName || t("(anonymous)")}</span>
                <span className={s.dim}>{locationLabel(f.url || script?.url || `VM${f.location.scriptId}`, f.location.lineNumber)}</span>
              </button>
            );
          })}
          {(() => {
            const rows: ReactNode[] = [];
            for (let trace = paused?.asyncStackTrace; trace; trace = trace.parent) {
              rows.push(
                <div key={`a${rows.length}`} className={s.stackAsync}>
                  {trace.description || "async"}
                </div>,
              );
              trace.callFrames.forEach((f, i) =>
                rows.push(
                  <button key={`a${rows.length}-${i}`} type="button" className={cx(s.frameRow, s.frameAsync)} onClick={() => session.showLocation(f.scriptId, f.url, f.lineNumber, f.columnNumber)}>
                    <span>{f.functionName || t("(anonymous)")}</span>
                    <span className={s.dim}>{locationLabel(f.url, f.lineNumber)}</span>
                  </button>,
                ),
              );
            }
            return rows;
          })()}
        </Section>
        <Section
          title={t("XHR/fetch Breakpoints")}
          open={dbg.xhrBreakpoints.length > 0}
          actions={<ToolButton icon={Plus} title={t("Add XHR/fetch breakpoint")} onClick={() => setXhrDraft("")} />}
        >
          {dbg.xhrBreakpoints.map((b) => (
            <div key={b.url} className={s.bpRow}>
              <input type="checkbox" checked={b.enabled} aria-label={t("Enabled")} onChange={(e) => dbg.setXhrBreakpoint(b.url, e.target.checked)} />
              <span className={s.bpLabel}>{b.url ? t("URL contains \"{0}\"", { 0: b.url }) : t("Any XHR or fetch")}</span>
              <button type="button" className={s.rowRemove} title={t("Remove")} onClick={() => dbg.removeXhrBreakpoint(b.url)}>
                <X size={11} />
              </button>
            </div>
          ))}
          {xhrDraft !== null && (
            <input
              className={s.inlineInput}
              autoFocus
              placeholder={t("Break when URL contains")}
              aria-label={t("Break when URL contains")}
              onBlur={() => setXhrDraft(null)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setXhrDraft(null);
                if (e.key === "Enter") {
                  dbg.setXhrBreakpoint(e.currentTarget.value, true);
                  setXhrDraft(null);
                }
              }}
            />
          )}
        </Section>
        <Section title={t("DOM Breakpoints")} open={dbg.domBreakpoints.length > 0}>
          {dbg.domBreakpoints.length === 0 && <div className={s.dbgEmpty}>{t("Set them from the Elements context menu.")}</div>}
          {dbg.domBreakpoints.map((b) => (
            <div key={`${b.nodeId}-${b.type}`} className={s.bpRow}>
              <span className={s.bpLabel}>
                {b.label} <span className={s.dim}>{b.type}</span>
              </span>
              <button type="button" className={s.rowRemove} title={t("Remove")} onClick={() => dbg.setDomBreakpoint(b.nodeId, b.type, b.label, false)}>
                <X size={11} />
              </button>
            </div>
          ))}
        </Section>
        <Section title={t("Event Listener Breakpoints")} open={false}>
          {EVENT_BREAKPOINTS.map((category) => (
            <details key={category.category} className={s.eventCategory}>
              <summary>{t(category.category)}</summary>
              {category.events.map((eventName) => (
                <Check key={eventName} label={eventName} checked={dbg.eventBreakpoints.has(eventName)} onChange={(on) => dbg.toggleEventBreakpoint(eventName, on)} />
              ))}
            </details>
          ))}
        </Section>
      </div>
    </div>
  );
}

// ---- the pane ------------------------------------------------------------------------------

function QuickOpen({ session, onPick, onClose }: { session: DevtoolsSession; onPick: (id: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const needle = query.toLowerCase();
  const items = [...session.debugger.sources.values()]
    .filter((source) => !source.url.startsWith("data:"))
    .map((source) => ({ source, name: urlName(source.url) || source.url }))
    .filter(({ name, source }) => !needle || name.toLowerCase().includes(needle) || source.url.toLowerCase().includes(needle))
    .sort((a, b) => Number(!a.name.toLowerCase().startsWith(needle)) - Number(!b.name.toLowerCase().startsWith(needle)) || a.name.localeCompare(b.name))
    .slice(0, 60);
  return (
    <div className={s.quickOpen}>
      <input
        className={s.quickInput}
        autoFocus
        value={query}
        placeholder={t("Open file")}
        aria-label={t("Open file")}
        onBlur={onClose}
        onChange={(e) => {
          setQuery(e.target.value);
          setAt(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose();
          if (e.key === "ArrowDown") setAt((a) => Math.min(items.length - 1, a + 1));
          if (e.key === "ArrowUp") setAt((a) => Math.max(0, a - 1));
          if (e.key === "Enter" && items[at]) onPick(items[at].source.id);
        }}
      />
      <div className={s.quickList}>
        {items.map(({ source, name }, i) => (
          <button
            key={source.id}
            type="button"
            className={cx(s.quickItem, i === at && s.quickItemActive)}
            onMouseDown={(e) => {
              e.preventDefault();
              onPick(source.id);
            }}
          >
            <FileIcon source={source} />
            <span>{name}</span>
            <span className={s.dim}>{source.url}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function SourcesPane({ session, active }: { session: DevtoolsSession; active: boolean }) {
  const dbg = session.debugger;
  useSignal(dbg.pauseChanged);
  const [files, setFiles] = useState<OpenFile[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [reveal, setReveal] = useState<{ line: number; seq: number } | null>(null);
  const [navigatorShown, setNavigatorShown] = useState(true);
  const [quickOpen, setQuickOpen] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  const { width } = useSize(box);

  function openSource(id: string, line?: number) {
    setFiles((prev) => (prev.some((f) => f.id === id) ? prev : [...prev, { id, pretty: false }]));
    setCurrent(id);
    if (line !== undefined) setReveal({ line, seq: Date.now() });
  }

  // Requests from other panes.
  const request = session.reveal.value();
  const handled = useRef(0);
  useEffect(() => {
    if (!active || !request || request.pane !== "sources" || !request.sourceId || handled.current === request.seq) return;
    handled.current = request.seq;
    openSource(request.sourceId, request.line);
  }, [active, request]);

  // A pause opens the paused file.
  const frame = dbg.paused?.callFrames[dbg.selectedFrame];
  const pausedKey = frame ? `${frame.callFrameId}` : "";
  useEffect(() => {
    if (!frame) return;
    const location = dbg.uiLocation(frame.location.scriptId, frame.url, frame.location.lineNumber, frame.location.columnNumber ?? 0);
    if (location) openSource(location.sourceId, location.line);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pausedKey]);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "F8" || ((e.ctrlKey || e.metaKey) && e.key === "\\")) {
      e.preventDefault();
      if (dbg.paused) dbg.resume();
      else dbg.pause();
    } else if (e.key === "F10" && dbg.paused) {
      e.preventDefault();
      dbg.stepOver();
    } else if (e.key === "F11" && dbg.paused) {
      e.preventDefault();
      if (e.shiftKey) dbg.stepOut();
      else dbg.stepInto();
    } else if (e.key === "F9" && dbg.paused) {
      e.preventDefault();
      session.cdp.fire("Debugger.stepInto");
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p") {
      e.preventDefault();
      setQuickOpen(true);
    }
  }

  const file = files.find((f) => f.id === current);
  const editorArea = (
    <div className={s.editorArea}>
      <div className={s.fileTabs}>
        <ToolButton icon={PanelLeft} title={navigatorShown ? t("Hide navigator") : t("Show navigator")} onClick={() => setNavigatorShown(!navigatorShown)} />
        {files.map((f) => (
          <div key={f.id} className={cx(s.fileTab, f.id === current && s.fileTabActive)}>
            <button type="button" className={s.fileTabLabel} title={f.id} onClick={() => setCurrent(f.id)}>
              {urlName(f.id) || f.id}
            </button>
            <button
              type="button"
              className={s.rowRemove}
              title={t("Close")}
              onClick={() => {
                const rest = files.filter((x) => x.id !== f.id);
                setFiles(rest);
                if (current === f.id) setCurrent(rest[rest.length - 1]?.id ?? null);
              }}
            >
              <X size={11} />
            </button>
          </div>
        ))}
      </div>
      {file ? (
        <Editor
          key={file.id}
          session={session}
          file={file}
          reveal={reveal}
          setPretty={(on) => setFiles((prev) => prev.map((f) => (f.id === file.id ? { ...f, pretty: on } : f)))}
        />
      ) : (
        <Empty>
          {t("Pick a file on the left, or press Ctrl+P to open one by name.")}
        </Empty>
      )}
    </div>
  );

  const main = (
    <Split
      id="sources-nav"
      initial={220}
      min={140}
      hideSecond={!navigatorShown}
      sideFirst
      first={editorArea}
      second={<Navigator session={session} openSource={openSource} current={current} />}
    />
  );

  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div ref={box} className={s.sources} onKeyDown={onKeyDown}>
      {quickOpen && (
        <QuickOpen
          session={session}
          onClose={() => setQuickOpen(false)}
          onPick={(id) => {
            setQuickOpen(false);
            openSource(id);
          }}
        />
      )}
      <Split id="sources-debugger" vertical={width > 0 && width < 760} initial={280} min={180} first={main} second={<DebuggerSidebar session={session} openSource={openSource} />} />
    </div>
  );
}
