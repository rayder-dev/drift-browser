import { ReactNode, useEffect, useState } from "react";
import { Plus, RefreshCw } from "lucide-react";
import { t } from "../../i18n";
import { useSignal } from "./cdp";
import { ELEMENT_NODE } from "./domModel";
import { locationLabel } from "./format";
import { ObjectTree, ValueInline } from "./ObjectView";
import type { CssProperty, CssStyle, MatchedStyles, Payload, RemoteObject, RuleMatch } from "./protocol";
import type { DevtoolsSession } from "./session";
import { Check, cx, Empty, Filter, InlineInput, SubTabs, ToolButton, Toolbar } from "./ui";
import s from "./DevTools.module.css";

type Tab = "styles" | "computed" | "layout" | "listeners" | "properties";

/** Properties a child takes from its parent. */
const INHERITED = new Set([
  "azimuth", "border-collapse", "border-spacing", "caption-side", "color", "cursor", "direction", "empty-cells",
  "font", "font-family", "font-feature-settings", "font-kerning", "font-size", "font-size-adjust", "font-stretch",
  "font-style", "font-variant", "font-variant-ligatures", "font-variant-caps", "font-variant-numeric",
  "font-weight", "hyphens", "letter-spacing", "line-height", "list-style", "list-style-image",
  "list-style-position", "list-style-type", "orphans", "overflow-wrap", "quotes", "tab-size", "text-align",
  "text-align-last", "text-indent", "text-rendering", "text-shadow", "text-transform", "visibility",
  "white-space", "widows", "word-break", "word-spacing", "word-wrap", "writing-mode", "pointer-events",
  "-webkit-font-smoothing", "accent-color", "caret-color", "color-scheme", "image-rendering", "paint-order",
  "user-select", "text-decoration-skip-ink", "text-underline-position", "font-optical-sizing", "font-synthesis",
]);

const PSEUDO_STATES = ["active", "hover", "focus", "visited", "focus-within", "focus-visible", "target"];

const COLOR_VALUE = /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color)\(.*\)|[a-z]+)$/i;

function ColorSwatch({ value }: { value: string }) {
  const v = value.trim();
  if (!COLOR_VALUE.test(v) || !CSS.supports("color", v) || /^(inherit|initial|unset|revert|currentcolor|transparent)$/i.test(v)) return null;
  return <span className={s.swatch} style={{ background: v }} />;
}

export function ElementSidebar({ session }: { session: DevtoolsSession }) {
  const [tab, setTab] = useState<Tab>("styles");
  const dom = session.dom;
  useSignal(dom.selectionChanged);
  const node = dom.selectedId !== null ? dom.nodes.get(dom.selectedId) : undefined;
  const isElement = node?.type === ELEMENT_NODE;

  return (
    <div className={s.sidebar}>
      <SubTabs<Tab>
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "styles", label: t("Styles") },
          { id: "computed", label: t("Computed") },
          { id: "layout", label: t("Layout") },
          { id: "listeners", label: t("Event Listeners") },
          { id: "properties", label: t("Properties") },
        ]}
      />
      <div className={s.sidebarBody}>
        {!node ? (
          <Empty>{t("Select an element.")}</Empty>
        ) : !isElement && tab !== "properties" ? (
          <Empty>{t("Styles apply to elements only.")}</Empty>
        ) : tab === "styles" ? (
          <StylesView session={session} nodeId={node.id} />
        ) : tab === "computed" ? (
          <ComputedView session={session} nodeId={node.id} />
        ) : tab === "layout" ? (
          <LayoutView session={session} nodeId={node.id} />
        ) : tab === "listeners" ? (
          <ListenersView session={session} nodeId={node.id} />
        ) : (
          <PropertiesView session={session} nodeId={node.id} />
        )}
      </div>
    </div>
  );
}

/** Reloads `load` whenever the node or its styles change. */
function useNodeData<T>(session: DevtoolsSession, nodeId: number, load: () => Promise<T>): [T | null, string, () => void] {
  const version = useSignal(session.dom.stylesChanged);
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let live = true;
    load()
      .then((d) => {
        if (!live) return;
        setData(d);
        setError("");
      })
      .catch((e) => live && setError(String(e)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodeId, version, nonce]);
  return [data, error, () => setNonce((n) => n + 1)];
}

// ---- Styles ---------------------------------------------------------------------

interface Section {
  key: string;
  title: ReactNode;
  subtitle?: string;
  source?: ReactNode;
  style: CssStyle;
  editable: boolean;
  inherited: boolean;
}

/** Offset of a protocol (line, column) inside the style's own text. */
function offsetInStyle(style: CssStyle, line: number, column: number): number {
  const range = style.range!;
  const text = style.cssText ?? "";
  let offset = 0;
  let current = range.startLine;
  let col = range.startColumn;
  while (current < line) {
    const nl = text.indexOf("\n", offset);
    if (nl < 0) return text.length;
    offset = nl + 1;
    current++;
    col = 0;
  }
  return offset + (column - col);
}

function shownProperties(style: CssStyle): CssProperty[] {
  const shorthands = (style.shorthandEntries ?? []).map((e) => e.name);
  return style.cssProperties.filter((p) => {
    if (p.range || p.disabled) return true;
    if (style.range) return false; // implicit longhands of an editable rule
    return !shorthands.some((sh) => p.name !== sh && p.name.startsWith(`${sh}-`));
  });
}

function StylesView({ session, nodeId }: { session: DevtoolsSession; nodeId: number }) {
  const cdp = session.cdp;
  const [filter, setFilter] = useState("");
  const [showStates, setShowStates] = useState(false);
  const [states, setStates] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState<string | null>(null);
  const [newRule, setNewRule] = useState(false);
  const [editing, setEditing] = useState<{ section: string; prop: number; part: "name" | "value" } | null>(null);
  const [styles, error, reload] = useNodeData(session, nodeId, () =>
    cdp.send<MatchedStyles>("CSS.getMatchedStylesForNode", { nodeId }),
  );

  useEffect(() => {
    setStates(new Set());
  }, [nodeId]);

  if (error) return <Empty>{error}</Empty>;
  if (!styles) return <Empty>{t("Loading…")}</Empty>;

  const sheetLink = (rule: { styleSheetId?: string; style: CssStyle; origin: string }) => {
    if (rule.origin === "user-agent") return <span className={s.dim}>{t("user agent stylesheet")}</span>;
    const header = rule.styleSheetId ? session.debugger.styleSheets.get(rule.styleSheetId) : undefined;
    if (!header) return null;
    const line = (rule.style.range?.startLine ?? 0);
    if (header.isInline || !header.sourceURL) {
      return (
        <button type="button" className={s.link} onClick={() => session.show("sources", { sourceId: header.sourceURL, line })}>
          {header.sourceURL ? `${locationLabel(header.sourceURL, line)}` : "<style>"}
        </button>
      );
    }
    return (
      <button type="button" className={s.link} title={header.sourceURL} onClick={() => session.show("sources", { sourceId: header.sourceURL, line })}>
        {locationLabel(header.sourceURL, line)}
      </button>
    );
  };

  const ruleSection = (match: RuleMatch, key: string, inherited: boolean): Section => {
    const rule = match.rule;
    const selectors = rule.selectorList.selectors.map((sel, i) => (
      <span key={i} className={match.matchingSelectors.includes(i) ? s.selMatch : s.selNoMatch}>
        {i > 0 && ", "}
        {sel.text}
      </span>
    ));
    const at = [...(rule.media ?? []), ...(rule.containerQueries ?? []), ...(rule.supports ?? []), ...(rule.layers ?? [])]
      .map((m) => m.text)
      .join(" · ");
    return {
      key,
      title: selectors,
      subtitle: at || undefined,
      source: sheetLink(rule),
      style: rule.style,
      editable: Boolean(rule.style.styleSheetId && rule.style.range && rule.origin !== "user-agent"),
      inherited,
    };
  };

  const sections: Section[] = [];
  if (styles.inlineStyle) {
    sections.push({ key: "inline", title: "element.style", style: styles.inlineStyle, editable: Boolean(styles.inlineStyle.styleSheetId), inherited: false });
  }
  [...(styles.matchedCSSRules ?? [])].reverse().forEach((m, i) => sections.push(ruleSection(m, `rule${i}`, false)));
  if (styles.attributesStyle && styles.attributesStyle.cssProperties.length > 0) {
    sections.push({ key: "attrs", title: t("Style attributes"), style: styles.attributesStyle, editable: false, inherited: false });
  }
  const inheritedHeaders: Record<string, string> = {};
  (styles.inherited ?? []).forEach((entry, depth) => {
    const ancestors = session.dom.ancestors(nodeId).reverse();
    const owner = ancestors[depth + 1];
    const label = owner ? session.dom.label(owner) : "";
    const before = sections.length;
    if (entry.inlineStyle && entry.inlineStyle.cssProperties.some((p) => INHERITED.has(p.name))) {
      sections.push({ key: `inh${depth}-inline`, title: "style attribute", style: entry.inlineStyle, editable: Boolean(entry.inlineStyle.styleSheetId), inherited: true });
    }
    [...entry.matchedCSSRules]
      .reverse()
      .filter((m) => m.rule.style.cssProperties.some((p) => INHERITED.has(p.name)))
      .forEach((m, i) => sections.push(ruleSection(m, `inh${depth}-${i}`, true)));
    if (sections.length > before) inheritedHeaders[sections[before].key] = label;
  });
  const pseudoSections: { label: string; sections: Section[] }[] = (styles.pseudoElements ?? []).map((p, pi) => ({
    label: `::${p.pseudoType}${p.pseudoIdentifier ? `(${p.pseudoIdentifier})` : ""}`,
    sections: [...p.matches].reverse().map((m, i) => ruleSection(m, `pseudo${pi}-${i}`, false)),
  }));

  // Which declarations lose: an earlier (more specific) section wins,
  // `!important` beats anything without it, and nothing inherited beats
  // what the element sets itself.
  const winners = new Map<string, { important: boolean; inherited: boolean }>();
  const overridden = new Set<CssProperty>();
  for (const section of sections) {
    for (const p of shownProperties(section.style)) {
      if (p.disabled || p.parsedOk === false) continue;
      if (section.inherited && !INHERITED.has(p.name) && !p.name.startsWith("--")) continue;
      const winner = winners.get(p.name);
      if (!winner) {
        winners.set(p.name, { important: Boolean(p.important), inherited: section.inherited });
      } else if (p.important && !winner.important && !(section.inherited && !winner.inherited)) {
        winners.set(p.name, { important: true, inherited: section.inherited });
      } else {
        overridden.add(p);
      }
    }
  }

  async function writeStyle(style: CssStyle, text: string) {
    if (!style.styleSheetId || !style.range) return;
    try {
      await cdp.send("CSS.setStyleTexts", { edits: [{ styleSheetId: style.styleSheetId, range: style.range, text }] });
    } catch {
      /* rejected: the text did not parse */
    }
    reload();
  }

  function replaceProperty(style: CssStyle, p: CssProperty, replacement: string) {
    const text = style.cssText ?? "";
    if (!p.range) return writeStyle(style, `${text.trimEnd()} ${replacement}`.trim());
    const start = offsetInStyle(style, p.range.startLine, p.range.startColumn);
    const end = offsetInStyle(style, p.range.endLine, p.range.endColumn);
    return writeStyle(style, text.slice(0, start) + replacement + text.slice(end));
  }

  function toggle(style: CssStyle, p: CssProperty) {
    const text = p.text ?? `${p.name}: ${p.value};`;
    const replacement = p.disabled ? text.replace(/^\/\*\s*/, "").replace(/\s*\*\/$/, "") : `/* ${text.trim()} */`;
    return replaceProperty(style, p, replacement);
  }

  function setPart(style: CssStyle, p: CssProperty, part: "name" | "value", value: string) {
    const name = part === "name" ? value.trim() : p.name;
    const val = part === "value" ? value.trim() : p.value;
    if (!name) return replaceProperty(style, p, "");
    const important = p.important && !/!important/.test(val) ? " !important" : "";
    return replaceProperty(style, p, `${name}: ${val}${important};`);
  }

  async function addProperty(style: CssStyle, declaration: string) {
    const text = declaration.trim();
    if (!text) return;
    const withSemicolon = text.endsWith(";") ? text : `${text};`;
    if (!style.styleSheetId || !style.range) {
      // An element with no style attribute yet.
      await session.dom.setAttributesAsText(nodeId, `style="${withSemicolon.replace(/"/g, "&quot;")}"`, "style").catch(() => {});
      reload();
      return;
    }
    await writeStyle(style, `${(style.cssText ?? "").trimEnd()}${style.cssText?.trim() ? " " : ""}${withSemicolon}`);
  }

  async function addRule(selector: string) {
    const node = session.dom.nodes.get(nodeId);
    if (!selector.trim() || !node) return;
    try {
      const frameId = node.frameId ?? session.mainFrameId;
      const { styleSheetId } = await cdp.send("CSS.createStyleSheet", { frameId });
      const { text } = await cdp.send("CSS.getStyleSheetText", { styleSheetId });
      const lines = String(text).split("\n");
      const line = lines.length - 1;
      const column = lines[line].length;
      await cdp.send("CSS.addRule", {
        styleSheetId,
        ruleText: `${selector.trim()} {}`,
        location: { startLine: line, startColumn: column, endLine: line, endColumn: column },
      });
    } catch {
      /* not a valid selector */
    }
    reload();
  }

  function setState(state: string, on: boolean) {
    const next = new Set(states);
    if (on) next.add(state);
    else next.delete(state);
    setStates(next);
    cdp.fire("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [...next] });
    window.setTimeout(reload, 50);
  }

  const needle = filter.trim().toLowerCase();
  const renderSection = (section: Section) => {
    const props = shownProperties(section.style).filter(
      (p) =>
        (!section.inherited || INHERITED.has(p.name) || p.name.startsWith("--")) &&
        (!needle || p.name.includes(needle) || p.value.toLowerCase().includes(needle)),
    );
    if (needle && props.length === 0) return null;
    if (section.inherited && props.length === 0) return null;
    return (
      <div key={section.key}>
        {inheritedHeaders[section.key] !== undefined && (
          <div className={s.inheritedHeader}>
            {t("Inherited from")} <span className={s.selMatch}>{inheritedHeaders[section.key]}</span>
          </div>
        )}
        <div className={s.rule}>
          {section.subtitle && <div className={s.ruleAt}>{section.subtitle}</div>}
          <div className={s.ruleHead}>
            <span className={s.ruleSelector}>
              {section.title} {"{"}
            </span>
            <span className={s.ruleSource}>{section.source}</span>
          </div>
          {props.map((p, i) => {
            const editingThis = editing?.section === section.key && editing.prop === i;
            return (
              <div key={i} className={cx(s.decl, (overridden.has(p) || p.disabled) && s.declOverridden, p.parsedOk === false && s.declInvalid)}>
                {section.editable ? (
                  <input
                    type="checkbox"
                    className={s.declCheck}
                    checked={!p.disabled}
                    title={p.disabled ? t("Enable property") : t("Disable property")}
                    onChange={() => void toggle(section.style, p)}
                  />
                ) : (
                  <span className={s.declCheckSpace} />
                )}
                {editingThis && editing?.part === "name" ? (
                  <InlineInput
                    initial={p.name}
                    onCommit={(v) => {
                      setEditing(null);
                      if (v !== p.name) void setPart(section.style, p, "name", v);
                    }}
                    onCancel={() => setEditing(null)}
                  />
                ) : (
                  <button
                    type="button"
                    className={s.declName}
                    disabled={!section.editable}
                    onClick={() => setEditing({ section: section.key, prop: i, part: "name" })}
                  >
                    {p.name}
                  </button>
                )}
                <span className={s.declColon}>: </span>
                {editingThis && editing?.part === "value" ? (
                  <InlineInput
                    initial={p.value}
                    onCommit={(v) => {
                      setEditing(null);
                      if (v !== p.value) void setPart(section.style, p, "value", v);
                    }}
                    onCancel={() => setEditing(null)}
                  />
                ) : (
                  <button
                    type="button"
                    className={s.declValue}
                    disabled={!section.editable}
                    onClick={() => setEditing({ section: section.key, prop: i, part: "value" })}
                  >
                    <ColorSwatch value={p.value} />
                    {p.value}
                    {p.important && " !important"}
                  </button>
                )}
                <span className={s.declColon}>;</span>
              </div>
            );
          })}
          {adding === section.key ? (
            <div className={s.decl}>
              <span className={s.declCheckSpace} />
              <InlineInput
                initial=""
                onCommit={(v) => {
                  setAdding(null);
                  void addProperty(section.style, v);
                }}
                onCancel={() => setAdding(null)}
              />
            </div>
          ) : null}
          {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
          <div
            className={cx(s.ruleClose, section.editable && s.ruleCloseEditable)}
            title={section.editable ? t("Click to add a property") : undefined}
            onClick={() => section.editable && setAdding(section.key)}
          >
            {"}"}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className={s.styles}>
      <Toolbar>
        <Filter value={filter} onChange={setFilter} placeholder={t("Filter")} />
        <button type="button" className={cx(s.chip, (showStates || states.size > 0) && s.chipActive)} onClick={() => setShowStates(!showStates)} title={t("Force element state")}>
          :hov
        </button>
        <ToolButton icon={Plus} title={t("New style rule")} onClick={() => setNewRule(true)} />
      </Toolbar>
      {showStates && (
        <div className={s.pseudoStates}>
          {PSEUDO_STATES.map((state) => (
            <Check key={state} label={`:${state}`} checked={states.has(state)} onChange={(on) => setState(state, on)} />
          ))}
        </div>
      )}
      {newRule && (
        <div className={s.rule}>
          <InlineInput
            initial={session.dom.nodes.get(nodeId) ? session.dom.label(session.dom.nodes.get(nodeId)!) : ""}
            onCommit={(v) => {
              setNewRule(false);
              void addRule(v);
            }}
            onCancel={() => setNewRule(false)}
          />
        </div>
      )}
      {sections.map(renderSection)}
      {pseudoSections.map((group) =>
        group.sections.length === 0 ? null : (
          <div key={group.label}>
            <div className={s.inheritedHeader}>
              {t("Pseudo element")} <span className={s.selMatch}>{group.label}</span>
            </div>
            {group.sections.map(renderSection)}
          </div>
        ),
      )}
    </div>
  );
}

// ---- Computed -------------------------------------------------------------------

function ComputedView({ session, nodeId }: { session: DevtoolsSession; nodeId: number }) {
  const [filter, setFilter] = useState("");
  const [all, setAll] = useState(false);
  const [computed, error] = useNodeData(session, nodeId, async () => {
    const { computedStyle } = await session.cdp.send("CSS.getComputedStyleForNode", { nodeId });
    return computedStyle as { name: string; value: string }[];
  });
  const [authored, setAuthored] = useState<Set<string> | null>(null);
  useEffect(() => {
    let live = true;
    session.cdp
      .send<MatchedStyles>("CSS.getMatchedStylesForNode", { nodeId })
      .then((m) => {
        if (!live) return;
        const names = new Set<string>();
        const add = (style?: CssStyle) => style?.cssProperties.forEach((p) => names.add(p.name));
        add(m.inlineStyle);
        m.matchedCSSRules?.forEach((r) => r.rule.origin !== "user-agent" && add(r.rule.style));
        m.inherited?.forEach((i) => {
          add(i.inlineStyle);
          i.matchedCSSRules.forEach((r) => r.rule.origin !== "user-agent" && r.rule.style.cssProperties.forEach((p) => INHERITED.has(p.name) && names.add(p.name)));
        });
        setAuthored(names);
      })
      .catch(() => setAuthored(null));
    return () => {
      live = false;
    };
  }, [nodeId, session]);

  if (error) return <Empty>{error}</Empty>;
  if (!computed) return <Empty>{t("Loading…")}</Empty>;
  const needle = filter.trim().toLowerCase();
  const rows = computed
    .filter((p) => !p.name.startsWith("--") || all)
    .filter((p) => all || !authored || authored.has(p.name))
    .filter((p) => !needle || p.name.includes(needle) || p.value.toLowerCase().includes(needle))
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div className={s.computed}>
      <Toolbar>
        <Filter value={filter} onChange={setFilter} placeholder={t("Filter")} />
        <Check label={t("Show all")} checked={all} onChange={setAll} />
      </Toolbar>
      <LayoutView session={session} nodeId={nodeId} compact />
      {rows.map((p) => (
        <div key={p.name} className={s.computedRow}>
          <span className={s.declName}>{p.name}</span>
          <span className={s.computedValue}>
            <ColorSwatch value={p.value} />
            {p.value}
          </span>
        </div>
      ))}
    </div>
  );
}

// ---- Layout: the box model --------------------------------------------------------

function LayoutView({ session, nodeId, compact }: { session: DevtoolsSession; nodeId: number; compact?: boolean }) {
  const [box, error] = useNodeData(session, nodeId, async () => {
    const [{ model }, { computedStyle }] = await Promise.all([
      session.cdp.send("DOM.getBoxModel", { nodeId }),
      session.cdp.send("CSS.getComputedStyleForNode", { nodeId }),
    ]);
    const get = (name: string) => (computedStyle as { name: string; value: string }[]).find((p) => p.name === name)?.value ?? "";
    return { model, get };
  });
  if (error) return compact ? null : <Empty>{t("This element has no box.")}</Empty>;
  if (!box) return null;
  const { model, get } = box;
  const q = (quad: number[], i: number) => quad[i];
  const r = (n: number) => {
    const v = Math.round(n * 100) / 100;
    return v === 0 ? "–" : String(v);
  };
  const edges = (outer: number[], inner: number[]) => ({
    top: q(inner, 1) - q(outer, 1),
    right: q(outer, 2) - q(inner, 2),
    bottom: q(outer, 5) - q(inner, 5),
    left: q(inner, 0) - q(outer, 0),
  });
  const margin = edges(model.margin, model.border);
  const border = edges(model.border, model.padding);
  const padding = edges(model.padding, model.content);
  const contentW = q(model.content, 2) - q(model.content, 0);
  const contentH = q(model.content, 5) - q(model.content, 1);
  const position = get("position");
  const layer = (kind: string, label: string, e: { top: number; right: number; bottom: number; left: number }, inner: ReactNode) => (
    <div className={cx(s.boxLayer, s[`box_${kind}`])}>
      <span className={s.boxLabel}>{label}</span>
      <span className={s.boxTop}>{r(e.top)}</span>
      <div className={s.boxMiddle}>
        <span className={s.boxSide}>{r(e.left)}</span>
        {inner}
        <span className={s.boxSide}>{r(e.right)}</span>
      </div>
      <span className={s.boxBottom}>{r(e.bottom)}</span>
    </div>
  );
  const sizes = (
    <div className={cx(s.boxLayer, s.box_content)}>
      {r(contentW)} × {r(contentH)}
    </div>
  );
  const inner = layer("margin", t("margin"), margin, layer("border", t("border"), border, layer("padding", t("padding"), padding, sizes)));
  if (position && position !== "static") {
    const offsets = { top: parseFloat(get("top")) || 0, right: parseFloat(get("right")) || 0, bottom: parseFloat(get("bottom")) || 0, left: parseFloat(get("left")) || 0 };
    return <div className={s.boxModel}>{layer("position", position, offsets, inner)}</div>;
  }
  return <div className={s.boxModel}>{inner}</div>;
}

// ---- Event listeners --------------------------------------------------------------

interface Listener {
  type: string;
  useCapture: boolean;
  passive: boolean;
  once: boolean;
  scriptId: string;
  lineNumber: number;
  columnNumber: number;
  handler?: RemoteObject;
  owner: string;
  ownerId: string;
}

function ListenersView({ session, nodeId }: { session: DevtoolsSession; nodeId: number }) {
  const [ancestors, setAncestors] = useState(true);
  const [listeners, error, reload] = useNodeData(session, nodeId, async () => {
    const targets: { label: string; objectId: string }[] = [];
    const chain = ancestors ? session.dom.ancestors(nodeId).reverse() : [session.dom.nodes.get(nodeId)!];
    for (const node of chain) {
      try {
        const { object } = await session.cdp.send("DOM.resolveNode", { nodeId: node.id, objectGroup: "listeners" });
        targets.push({ label: session.dom.label(node), objectId: object.objectId });
      } catch {
        /* gone */
      }
    }
    if (ancestors) {
      for (const expression of ["document", "window"]) {
        const { result } = await session.cdp.send("Runtime.evaluate", { expression, objectGroup: "listeners" });
        if (result.objectId) targets.push({ label: expression, objectId: result.objectId });
      }
    }
    const all: Listener[] = [];
    for (const target of targets) {
      const { listeners } = await session.cdp.send("DOMDebugger.getEventListeners", { objectId: target.objectId, depth: 0 });
      for (const l of listeners as Payload[]) all.push({ ...l, owner: target.label, ownerId: target.objectId });
    }
    return all;
  });

  useEffect(() => reload(), [ancestors]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <Empty>{error}</Empty>;
  if (!listeners) return <Empty>{t("Loading…")}</Empty>;
  const byType = new Map<string, Listener[]>();
  for (const l of listeners) byType.set(l.type, [...(byType.get(l.type) ?? []), l]);
  const types = [...byType.keys()].sort();

  async function remove(l: Listener) {
    if (!l.handler?.objectId) return;
    await session.cdp
      .send("Runtime.callFunctionOn", {
        objectId: l.ownerId,
        functionDeclaration: "function(type,handler,capture){this.removeEventListener(type,handler,capture)}",
        arguments: [{ value: l.type }, { objectId: l.handler.objectId }, { value: l.useCapture }],
      })
      .catch(() => {});
    reload();
  }

  return (
    <div className={s.listeners}>
      <Toolbar>
        <Check label={t("Ancestors")} checked={ancestors} onChange={setAncestors} />
        <ToolButton icon={RefreshCw} title={t("Refresh")} onClick={reload} label={t("Refresh")} />
      </Toolbar>
      {types.length === 0 && <Empty>{t("No event listeners.")}</Empty>}
      {types.map((type) => (
        <details key={type} className={s.listenerGroup} open={types.length < 6}>
          <summary className={s.listenerType}>{type}</summary>
          {byType.get(type)!.map((l, i) => {
            const script = session.debugger.scripts.get(l.scriptId);
            return (
              <div key={i} className={s.listenerRow}>
                <span className={s.selMatch}>{l.owner}</span>
                <span className={s.dim}>
                  {[l.useCapture && "capture", l.passive && "passive", l.once && "once"].filter(Boolean).join(" ")}
                </span>
                {l.handler && <ValueInline obj={l.handler} session={session} />}
                <button type="button" className={s.link} onClick={() => session.showLocation(l.scriptId, script?.url, l.lineNumber, l.columnNumber)}>
                  {locationLabel(script?.url || `VM${l.scriptId}`, l.lineNumber)}
                </button>
                <button type="button" className={s.textButton} onClick={() => void remove(l)}>
                  {t("Remove")}
                </button>
              </div>
            );
          })}
        </details>
      ))}
    </div>
  );
}

// ---- Properties ----------------------------------------------------------------------

function PropertiesView({ session, nodeId }: { session: DevtoolsSession; nodeId: number }) {
  const [object, error] = useNodeData(session, nodeId, async () => {
    const { object } = await session.cdp.send("DOM.resolveNode", { nodeId, objectGroup: "properties" });
    return object as RemoteObject;
  });
  if (error) return <Empty>{error}</Empty>;
  if (!object) return <Empty>{t("Loading…")}</Empty>;
  return (
    <div className={s.properties}>
      <ObjectTree key={object.objectId} obj={object} session={session} open />
    </div>
  );
}
