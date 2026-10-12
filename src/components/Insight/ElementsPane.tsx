import { KeyboardEvent, ReactNode, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, ChevronUp, Search, X } from "lucide-react";
import { t } from "../../i18n";
import { useSignal } from "./cdp";
import {
  COMMENT_NODE,
  DNode,
  DOCTYPE_NODE,
  DOCUMENT_NODE,
  ELEMENT_NODE,
  FRAGMENT_NODE,
  isVoidElement,
  Row,
  TEXT_NODE,
} from "./domModel";
import { ElementSidebar } from "./ElementSidebar";
import { copyText } from "./format";
import { storeAsGlobal } from "./ObjectView";
import type { DevtoolsSession } from "./session";
import { cx, Empty, InlineInput, Split, ToolButton, useMenu, useSize, VirtualList } from "./ui";
import s from "./DevTools.module.css";

const ROW_HEIGHT = 20;
const FLASH_MS = 1200;

type Editing = { id: number; what: "attr"; name: string } | { id: number; what: "newAttr" } | { id: number; what: "tag" } | { id: number; what: "text" } | { id: number; what: "html"; html: string };

function Attr({ name, value, onEdit }: { name: string; value: string; onEdit: () => void }) {
  const shown = value.length > 120 ? `${value.slice(0, 120)}…` : value;
  const isLink = (name === "href" || name === "src") && value;
  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <span
      className={s.domAttr}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onEdit();
      }}
    >
      {" "}
      <span className={s.domAttrName}>{name}</span>
      {value !== "" && (
        <>
          =<span className={cx(s.domAttrValue, isLink && s.domAttrLink)}>&quot;{shown}&quot;</span>
        </>
      )}
    </span>
  );
}

export function ElementsPane({ session, active }: { session: DevtoolsSession; active: boolean }) {
  const dom = session.dom;
  useSignal(dom.changed);
  useSignal(dom.selectionChanged);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<{ ids: number[]; at: number } | null>(null);
  const [scrollTo, setScrollTo] = useState<{ index: number; seq: number } | null>(null);
  const [openMenu, menu] = useMenu();
  const box = useRef<HTMLDivElement | null>(null);
  const tree = useRef<HTMLDivElement | null>(null);
  const { width, height } = useSize(box);

  useEffect(() => {
    if (active) void dom.ensureDocument();
  }, [active, dom]);

  const rows: Row[] = dom.rows();
  const selectedIndex = rows.findIndex((r) => r.id === dom.selectedId && !r.closing);

  // Keep the selected row in view when it is selected from elsewhere (the
  // picker, the Console, a breadcrumb).
  const lastSelected = useRef<number | null>(null);
  useEffect(() => {
    if (dom.selectedId !== lastSelected.current && selectedIndex >= 0) {
      lastSelected.current = dom.selectedId;
      setScrollTo({ index: selectedIndex, seq: Date.now() });
    }
  }, [dom.selectedId, selectedIndex]);

  if (session.state.value() === "failed") return <Empty>{session.error}</Empty>;
  if (dom.rootId === undefined) return <Empty>{t("Loading…")}</Empty>;

  const now = performance.now();

  function commitHtml(id: number, html: string) {
    void dom.setOuterHTML(id, html).catch(() => {});
  }

  function rowContent(node: DNode, row: Row): ReactNode {
    if (row.closing) {
      return <span className={s.domTag}>&lt;/{node.localName}&gt;</span>;
    }
    if (editing?.id === node.id && editing.what === "html") {
      return (
        <InlineInput
          multiline
          initial={editing.html}
          className={s.domHtmlEditor}
          onCommit={(v) => {
            setEditing(null);
            if (v !== editing.html) commitHtml(node.id, v);
          }}
          onCancel={() => setEditing(null)}
        />
      );
    }
    switch (node.type) {
      case TEXT_NODE: {
        if (editing?.id === node.id && editing.what === "text") {
          return (
            <InlineInput
              initial={node.value}
              onCommit={(v) => {
                setEditing(null);
                if (v !== node.value) void dom.setNodeValue(node.id, v);
              }}
              onCancel={() => setEditing(null)}
            />
          );
        }
        const text = node.value.trim().replace(/\s+/g, " ");
        return (
          // eslint-disable-next-line jsx-a11y/no-static-element-interactions
          <span className={s.domText} onDoubleClick={() => setEditing({ id: node.id, what: "text" })}>
            &quot;{text.length > 200 ? `${text.slice(0, 200)}…` : text}&quot;
          </span>
        );
      }
      case COMMENT_NODE:
        return <span className={s.domComment}>&lt;!--{node.value}--&gt;</span>;
      case DOCTYPE_NODE:
        return <span className={s.domComment}>&lt;!DOCTYPE {node.name}{node.publicId ? ` PUBLIC "${node.publicId}"` : ""}&gt;</span>;
      case DOCUMENT_NODE:
        return <span className={s.domMeta}>#document{node.documentURL ? ` (${node.documentURL})` : ""}</span>;
      case FRAGMENT_NODE:
        return <span className={s.domMeta}>{node.shadowRootType ? `#shadow-root (${node.shadowRootType})` : "#document-fragment"}</span>;
      default:
        break;
    }
    if (node.pseudoType) return <span className={s.domMeta}>::{node.pseudoType}</span>;
    const expanded = dom.expanded.has(node.id);
    const inline = dom.inlineText(node);
    const hasKids = dom.hasChildren(node);
    const tagName =
      editing?.id === node.id && editing.what === "tag" ? (
        <InlineInput
          initial={node.localName}
          onCommit={(v) => {
            setEditing(null);
            if (v && v !== node.localName) void dom.setNodeName(node.id, v);
          }}
          onCancel={() => setEditing(null)}
        />
      ) : (
        // eslint-disable-next-line jsx-a11y/no-static-element-interactions
        <span className={s.domTagName} onDoubleClick={(e) => {
          e.stopPropagation();
          setEditing({ id: node.id, what: "tag" });
        }}>
          {node.localName}
        </span>
      );
    return (
      <>
        <span className={s.domTag}>&lt;</span>
        {tagName}
        {node.attrs.map(([name, value]) =>
          editing?.id === node.id && editing.what === "attr" && editing.name === name ? (
            <span key={name}>
              {" "}
              <InlineInput
                initial={`${name}="${value}"`}
                onCommit={(v) => {
                  setEditing(null);
                  void dom.setAttributesAsText(node.id, v, name).catch(() => {});
                }}
                onCancel={() => setEditing(null)}
              />
            </span>
          ) : (
            <Attr key={name} name={name} value={value} onEdit={() => setEditing({ id: node.id, what: "attr", name })} />
          ),
        )}
        {editing?.id === node.id && editing.what === "newAttr" && (
          <span>
            {" "}
            <InlineInput
              initial=""
              onCommit={(v) => {
                setEditing(null);
                if (v.trim()) void dom.setAttributesAsText(node.id, v).catch(() => {});
              }}
              onCancel={() => setEditing(null)}
            />
          </span>
        )}
        <span className={s.domTag}>&gt;</span>
        {inline !== null && (
          <>
            <span className={s.domInlineText}>{inline}</span>
            <span className={s.domTag}>&lt;/{node.localName}&gt;</span>
          </>
        )}
        {inline === null && hasKids && !expanded && (
          <>
            <span className={s.domEllipsis}>…</span>
            <span className={s.domTag}>&lt;/{node.localName}&gt;</span>
          </>
        )}
        {inline === null && !hasKids && !isVoidElement(node) && <span className={s.domTag}>&lt;/{node.localName}&gt;</span>}
        {dom.selectedId === node.id && <span className={s.domDollar}> == $0</span>}
      </>
    );
  }

  async function hideElement(id: number) {
    try {
      const { object } = await session.cdp.send("DOM.resolveNode", { nodeId: id });
      await session.cdp.send("Runtime.callFunctionOn", {
        objectId: object.objectId,
        functionDeclaration: "function(){this.style.visibility=this.style.visibility==='hidden'?'':'hidden'}",
      });
    } catch {
      /* not an element any more */
    }
  }

  async function editHtml(id: number) {
    const html = await dom.outerHTML(id).catch(() => null);
    if (html !== null) setEditing({ id, what: "html", html });
  }

  function showMenu(e: React.MouseEvent, node: DNode) {
    e.preventDefault();
    dom.select(node.id);
    const isElement = node.type === ELEMENT_NODE;
    const domBreakpoint = (type: string) => session.debugger.domBreakpoints.some((b) => b.nodeId === node.id && b.type === type);
    openMenu(e, [
      { label: t("Add attribute"), disabled: !isElement, onClick: () => setEditing({ id: node.id, what: "newAttr" }) },
      { label: t("Edit as HTML"), disabled: !isElement, onClick: () => void editHtml(node.id) },
      { label: t("Delete element"), onClick: () => void dom.removeNode(node.id) },
      { separator: true },
      { label: t("Copy outerHTML"), disabled: !isElement, onClick: () => void dom.outerHTML(node.id).then(copyText) },
      { label: t("Copy selector"), disabled: !isElement, onClick: () => void copyText(dom.selector(node.id)) },
      { label: t("Copy JS path"), disabled: !isElement, onClick: () => void copyText(`document.querySelector(${JSON.stringify(dom.selector(node.id))})`) },
      { label: t("Copy XPath"), disabled: !isElement, onClick: () => void copyText(dom.xpath(node.id)) },
      { separator: true },
      { label: t("Hide element"), disabled: !isElement, onClick: () => void hideElement(node.id) },
      { label: t("Scroll into view"), disabled: !isElement, onClick: () => session.cdp.fire("DOM.scrollIntoViewIfNeeded", { nodeId: node.id }) },
      { label: t("Focus"), disabled: !isElement, onClick: () => session.cdp.fire("DOM.focus", { nodeId: node.id }) },
      {
        label: t("Store as global variable"),
        onClick: async () => {
          const { object } = await session.cdp.send("DOM.resolveNode", { nodeId: node.id });
          await storeAsGlobal(session, object);
        },
      },
      { separator: true },
      { label: t("Break on subtree modifications"), disabled: !isElement, checked: domBreakpoint("subtree-modified"), onClick: () => session.debugger.setDomBreakpoint(node.id, "subtree-modified", dom.label(node), !domBreakpoint("subtree-modified")) },
      { label: t("Break on attribute modifications"), disabled: !isElement, checked: domBreakpoint("attribute-modified"), onClick: () => session.debugger.setDomBreakpoint(node.id, "attribute-modified", dom.label(node), !domBreakpoint("attribute-modified")) },
      { label: t("Break on node removal"), disabled: !isElement, checked: domBreakpoint("node-removed"), onClick: () => session.debugger.setDomBreakpoint(node.id, "node-removed", dom.label(node), !domBreakpoint("node-removed")) },
      { separator: true },
      { label: t("Expand recursively"), onClick: () => void dom.expandAll(node.id) },
      { label: t("Collapse children"), onClick: () => dom.collapse(node.id) },
    ]);
  }

  function select(index: number) {
    const row = rows[Math.max(0, Math.min(rows.length - 1, index))];
    if (!row) return;
    dom.select(row.id);
    setScrollTo({ index: rows.indexOf(row), seq: Date.now() });
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (editing) return;
    const node = dom.selectedId !== null ? dom.nodes.get(dom.selectedId) : undefined;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      setSearching(true);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) dom.redo();
      else dom.undo();
      return;
    }
    if (!node) return;
    const visible = rows.map((r, i) => ({ r, i })).filter(({ r }) => !r.closing);
    const at = visible.findIndex(({ r }) => r.id === node.id);
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        if (at < visible.length - 1) select(visible[at + 1].i);
        break;
      case "ArrowUp":
        e.preventDefault();
        if (at > 0) select(visible[at - 1].i);
        break;
      case "ArrowRight":
        e.preventDefault();
        if (dom.hasChildren(node) && !dom.expanded.has(node.id)) void dom.expand(node.id);
        else if (at < visible.length - 1) select(visible[at + 1].i);
        break;
      case "ArrowLeft":
        e.preventDefault();
        if (dom.expanded.has(node.id)) dom.collapse(node.id);
        else if (node.parentId !== undefined && dom.nodes.get(node.parentId)?.type !== DOCUMENT_NODE) dom.select(node.parentId);
        break;
      case "Delete":
      case "Backspace":
        e.preventDefault();
        if (at < visible.length - 1) select(visible[at + 1].i);
        void dom.removeNode(node.id);
        break;
      case "h":
        void hideElement(node.id);
        break;
      case "F2":
        e.preventDefault();
        void editHtml(node.id);
        break;
      case "Enter":
        e.preventDefault();
        if (node.type === ELEMENT_NODE) setEditing({ id: node.id, what: "tag" });
        else if (node.type === TEXT_NODE) setEditing({ id: node.id, what: "text" });
        break;
    }
  }

  async function runSearch(q: string, step: number) {
    if (!q.trim()) {
      setResults(null);
      return;
    }
    let current = results;
    if (!current || q !== query) {
      const ids = await dom.search(q).catch(() => []);
      current = { ids, at: -1 };
    }
    if (current.ids.length === 0) {
      setResults(current);
      return;
    }
    const at = (current.at + step + current.ids.length) % current.ids.length;
    setResults({ ids: current.ids, at });
    dom.reveal(current.ids[at]);
  }

  const crumbs = dom.selectedId !== null ? dom.ancestors(dom.selectedId) : [];
  const vertical = width > 0 && width < 640;

  const treeView = (
    <div className={s.elements}>
      {searching && (
        <div className={s.searchBar}>
          <Search size={12} className={s.filterIcon} />
          <input
            className={s.filterInput}
            autoFocus
            value={query}
            placeholder={t("Find by string, selector, or XPath")}
            aria-label={t("Find by string, selector, or XPath")}
            onChange={(e) => {
              setQuery(e.target.value);
              setResults(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") void runSearch(query, e.shiftKey ? -1 : 1);
              if (e.key === "Escape") {
                setSearching(false);
                tree.current?.focus();
              }
            }}
          />
          <span className={s.dim}>{results ? `${results.ids.length ? results.at + 1 : 0} / ${results.ids.length}` : ""}</span>
          <ToolButton icon={ChevronUp} title={t("Previous")} onClick={() => void runSearch(query, -1)} />
          <ToolButton icon={ChevronDown} title={t("Next")} onClick={() => void runSearch(query, 1)} />
          <ToolButton icon={X} title={t("Close")} onClick={() => setSearching(false)} />
        </div>
      )}
      <div ref={tree} className={s.domTreeBox}>
        <VirtualList
          count={rows.length}
          rowHeight={ROW_HEIGHT}
          scrollTo={scrollTo}
          tabIndex={0}
          role="tree"
          label={t("Elements")}
          className={s.domTree}
          onKeyDown={onKeyDown}
          onMouseLeave={() => dom.highlight(null)}
          render={(index, style) => {
            const row = rows[index];
            const node = dom.nodes.get(row.id);
            if (!node) return null;
            const selected = dom.selectedId === node.id && !row.closing;
            const hasKids = !row.closing && dom.hasChildren(node) && dom.inlineText(node) === null;
            const expanded = dom.expanded.has(node.id);
            const modified = dom.modifiedAt.get(node.id);
            const flashing = modified !== undefined && now - modified < FLASH_MS;
            const editingHtml = editing?.id === node.id && editing.what === "html";
            return (
              // eslint-disable-next-line jsx-a11y/click-events-have-key-events
              <div
                key={flashing ? `f${modified}` : undefined}
                role="treeitem"
                tabIndex={-1}
                aria-selected={selected}
                aria-expanded={hasKids ? expanded : undefined}
                className={cx(s.domRow, selected && s.domRowSelected, flashing && s.domRowFlash, editingHtml && s.domRowEditing)}
                style={{ ...style, paddingLeft: 6 + row.depth * 14, height: editingHtml ? "auto" : style.height, zIndex: editingHtml ? 2 : undefined }}
                onMouseEnter={() => dom.highlight(node.type === ELEMENT_NODE ? node.id : null)}
                onClick={() => dom.select(node.id)}
                onContextMenu={(e) => showMenu(e, node)}
              >
                {hasKids ? (
                  <button
                    type="button"
                    tabIndex={-1}
                    className={s.domTwisty}
                    aria-label={expanded ? t("Collapse") : t("Expand")}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (e.altKey) void dom.expandAll(node.id);
                      else if (expanded) dom.collapse(node.id);
                      else void dom.expand(node.id);
                    }}
                  >
                    <ChevronRight size={11} className={cx(s.objToggle, expanded && s.objToggleOpen)} />
                  </button>
                ) : (
                  <span className={s.domTwisty} />
                )}
                <span className={s.domContent}>{rowContent(node, row)}</span>
              </div>
            );
          }}
        />
      </div>
      <div className={s.breadcrumbs}>
        {crumbs.map((node) => (
          <button
            key={node.id}
            type="button"
            className={cx(s.crumb, node.id === dom.selectedId && s.crumbActive)}
            onMouseEnter={() => dom.highlight(node.id)}
            onMouseLeave={() => dom.highlight(null)}
            onClick={() => dom.reveal(node.id)}
          >
            {dom.label(node)}
          </button>
        ))}
      </div>
      {menu}
    </div>
  );

  return (
    <div ref={box} className={s.fill}>
      <Split
        id="elements"
        vertical={vertical}
        initial={vertical ? Math.round(height * 0.45) || 260 : 320}
        min={140}
        first={treeView}
        second={<ElementSidebar session={session} />}
      />
    </div>
  );
}
