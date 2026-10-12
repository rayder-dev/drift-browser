import { CSSProperties, useEffect, useRef, useState } from "react";
import { CircleX, MoreVertical, PanelBottom, PanelLeft, PanelRight, Smartphone, SquareMousePointer, TriangleAlert, X } from "lucide-react";
import { useResetOnChange } from "../../hooks/useResetOnChange";
import { insightStartResize } from "../../lib/tauriApi";
import type { DockSide, InsightDock } from "../../lib/insightDock";
import { N_, t } from "../../i18n";
import { useSignal, useStore } from "./cdp";
import { DEVICES } from "./emulation";
import { ApplicationPane } from "./ApplicationPane";
import { ConsolePane } from "./ConsolePane";
import { ElementsPane } from "./ElementsPane";
import { NetworkPane } from "./NetworkPane";
import { MemoryPane, PerformancePane } from "./PerformancePane";
import { DeviceToolbar, RenderingPane } from "./RenderingPane";
import { SourcesPane } from "./SourcesPane";
import { closeAllSessions, quietOtherSessions, sessionFor, type DevtoolsSession, type PaneId } from "./session";
import { cx, Empty, PanelContext } from "./ui";
import s from "./DevTools.module.css";

/** Something the rest of the browser asked of the tools: open on the
 * Console (Ctrl+Shift+J), start picking an element (Ctrl+Shift+C), or
 * select the element under a point (the page's context menu). */
export interface InsightRequest {
  seq: number;
  kind: "console" | "inspect" | "inspectAt";
  x?: number;
  y?: number;
}

interface InsightPanelProps {
  open: boolean;
  activeTabId: string | null;
  /** The edge it is docked to and its size there. */
  dock: InsightDock;
  /** The page's own box beside it — a bottom-docked panel spans the page's
   * width and sits right under it. */
  pageWidth: number;
  pageHeight: number;
  request: InsightRequest | null;
  onDock: (side: DockSide) => void;
  onClose: () => void;
}

const PANES: { id: PaneId; label: string }[] = [
  { id: "elements", label: N_("Elements") },
  { id: "console", label: N_("Console") },
  { id: "sources", label: N_("Sources") },
  { id: "network", label: N_("Network") },
  { id: "performance", label: N_("Performance") },
  { id: "memory", label: N_("Memory") },
  { id: "application", label: N_("Application") },
  { id: "rendering", label: N_("Rendering") },
];

const DOCK_CHOICES = [
  { side: "left", Icon: PanelLeft, label: N_("Dock to left") },
  { side: "bottom", Icon: PanelBottom, label: N_("Dock to bottom") },
  { side: "right", Icon: PanelRight, label: N_("Dock to right") },
] as const;

const PANE_KEY = "drift.devtools.pane";

function loadPane(): PaneId {
  try {
    const saved = localStorage.getItem(PANE_KEY);
    if (saved && PANES.some((p) => p.id === saved)) return saved as PaneId;
  } catch {
    /* default */
  }
  return "elements";
}

// The browser's developer tools, laid out the way Chrome's are: a row of
// named tools across the top, the element picker and device mode before
// them, counters for errors and warnings, and a menu that docks the panel
// to either side of the page or below it. Every tool speaks the DevTools
// Protocol to the page through a session per tab (session.ts); closing the
// panel takes all of it back off the page.
export function InsightPanel({ open, activeTabId, dock, pageWidth, pageHeight, request, onDock, onClose }: InsightPanelProps) {
  const [pane, setPaneState] = useState<PaneId>(loadPane);
  const [menuOpen, setMenuOpen] = useState(false);
  const [visited, setVisited] = useState<Set<PaneId>>(() => new Set([loadPane()]));
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null);

  const setPane = (id: PaneId) => {
    setPaneState(id);
    setVisited((prev) => (prev.has(id) ? prev : new Set([...prev, id])));
    try {
      localStorage.setItem(PANE_KEY, id);
    } catch {
      /* not remembered */
    }
  };

  const session = open && activeTabId ? sessionFor(activeTabId) : null;

  // Closing the panel detaches from every tab it was attached to.
  useEffect(() => {
    if (!open) closeAllSessions();
  }, [open]);
  useEffect(() => () => closeAllSessions(), []);
  useEffect(() => {
    if (activeTabId) quietOtherSessions(activeTabId);
  }, [activeTabId]);
  useResetOnChange(activeTabId ?? "", () => setMenuOpen(false));

  // Requests from shortcuts and the page's context menu.
  const handled = useRef(0);
  useEffect(() => {
    if (!request || !session || handled.current === request.seq) return;
    handled.current = request.seq;
    if (request.kind === "console") setPane("console");
    else if (request.kind === "inspect") {
      setPane("elements");
      session.setInspecting(!session.inspecting.value());
    } else if (request.x !== undefined && request.y !== undefined) {
      setPane("elements");
      void session.inspectAt(request.x, request.y);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, session]);

  if (!open) return null;

  const side = dock.side;
  const place: CSSProperties =
    side === "bottom"
      ? { left: 0, top: pageHeight, width: pageWidth, height: dock.size }
      : side === "left"
        ? { left: 0, top: 0, bottom: 0, width: dock.size }
        : { right: 0, top: 0, bottom: 0, width: dock.size };

  return (
    <div ref={setRootEl} className={s.panel} data-side={side} style={place}>
      <PanelContext.Provider value={{ root: rootEl }}>
        {/* The edge facing the page. Dragged, Rust takes over and follows the
            pointer — it keeps hearing it over the page, which the chrome
            does not. */}
        <div
          className={s.resizeHandle}
          data-side={side}
          title={t("Drag to resize")}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            void insightStartResize();
          }}
        />
        {session ? (
          <Tools
            key={session.tabId}
            session={session}
            pane={pane}
            visited={visited}
            setPane={setPane}
            menuOpen={menuOpen}
            setMenuOpen={setMenuOpen}
            side={side}
            onDock={onDock}
            onClose={onClose}
          />
        ) : (
          <Empty>{t("No tab to inspect.")}</Empty>
        )}
      </PanelContext.Provider>
    </div>
  );
}

function Tools({
  session,
  pane,
  visited,
  setPane,
  menuOpen,
  setMenuOpen,
  side,
  onDock,
  onClose,
}: {
  session: DevtoolsSession;
  pane: PaneId;
  visited: Set<PaneId>;
  setPane: (id: PaneId) => void;
  menuOpen: boolean;
  setMenuOpen: (open: boolean) => void;
  side: DockSide;
  onDock: (side: DockSide) => void;
  onClose: () => void;
}) {
  const state = useStore(session.state);
  const inspecting = useStore(session.inspecting);
  const reveal = useStore(session.reveal);
  useSignal(session.console.changed);
  useSignal(session.emulation.changed);

  useEffect(() => {
    if (reveal) setPane(reveal.pane);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal]);

  let errors = 0;
  let warnings = 0;
  for (const m of session.console.messages) {
    if (m.level === "error") errors += m.count;
    else if (m.level === "warning") warnings += m.count;
  }

  const paneView = (id: PaneId) => {
    const active = pane === id;
    switch (id) {
      case "elements":
        return <ElementsPane session={session} active={active} />;
      case "console":
        return <ConsolePane session={session} active={active} />;
      case "sources":
        return <SourcesPane session={session} active={active} />;
      case "network":
        return <NetworkPane session={session} active={active} />;
      case "performance":
        return <PerformancePane session={session} active={active} />;
      case "memory":
        return <MemoryPane session={session} active={active} />;
      case "application":
        return <ApplicationPane session={session} active={active} />;
      case "rendering":
        return <RenderingPane session={session} />;
    }
  };

  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      className={s.tools}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "c") {
          e.preventDefault();
          e.stopPropagation();
          setPane("elements");
          session.setInspecting(!inspecting);
        } else if ((e.ctrlKey || e.metaKey) && (e.key === "[" || e.key === "]")) {
          e.preventDefault();
          const at = PANES.findIndex((p) => p.id === pane);
          const next = PANES[(at + (e.key === "]" ? 1 : PANES.length - 1)) % PANES.length];
          setPane(next.id);
        }
      }}
    >
      <div className={s.mainBar}>
        <button
          type="button"
          className={cx(s.toolButton, inspecting && s.toolButtonActive)}
          title={t("Select an element in the page to inspect it (Ctrl+Shift+C)")}
          aria-label={t("Select an element in the page to inspect it (Ctrl+Shift+C)")}
          aria-pressed={inspecting}
          onClick={() => {
            setPane("elements");
            session.setInspecting(!inspecting);
          }}
        >
          <SquareMousePointer size={15} />
        </button>
        <button
          type="button"
          className={cx(s.toolButton, session.emulation.device && s.toolButtonActive)}
          title={t("Toggle device toolbar")}
          aria-label={t("Toggle device toolbar")}
          aria-pressed={Boolean(session.emulation.device)}
          onClick={() => void session.emulation.setDevice(session.emulation.device ? null : DEVICES[1])}
        >
          <Smartphone size={15} />
        </button>
        <span className={s.toolSep} />
        <div className={s.paneTabs} role="tablist">
          {PANES.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={pane === id}
              className={cx(s.paneTab, pane === id && s.paneTabActive)}
              onClick={() => setPane(id)}
            >
              {t(label)}
            </button>
          ))}
        </div>
        <div className={s.mainBarEnd}>
          {errors > 0 && (
            <button type="button" className={s.counter} data-level="error" title={t("Errors: {0}", { 0: errors })} onClick={() => setPane("console")}>
              <CircleX size={11} /> {errors}
            </button>
          )}
          {warnings > 0 && (
            <button type="button" className={s.counter} data-level="warn" title={t("Warnings: {0}", { 0: warnings })} onClick={() => setPane("console")}>
              <TriangleAlert size={11} /> {warnings}
            </button>
          )}
          <div className={s.menuWrap}>
            <button
              type="button"
              className={s.toolButton}
              onClick={() => setMenuOpen(!menuOpen)}
              title={t("More options")}
              aria-label={t("More options")}
              aria-expanded={menuOpen}
            >
              <MoreVertical size={15} />
            </button>
            {menuOpen && (
              <div className={s.dockMenu} role="menu" tabIndex={-1} onMouseLeave={() => setMenuOpen(false)}>
                <div className={s.dockRow}>
                  <span>{t("Dock side")}</span>
                  <span className={s.dockButtons}>
                    {DOCK_CHOICES.map(({ side: to, Icon, label }) => (
                      <button
                        key={to}
                        type="button"
                        className={cx(s.toolButton, side === to && s.toolButtonActive)}
                        title={t(label)}
                        aria-label={t(label)}
                        onClick={() => {
                          onDock(to);
                          setMenuOpen(false);
                        }}
                      >
                        <Icon size={15} />
                      </button>
                    ))}
                  </span>
                </div>
              </div>
            )}
          </div>
          <button type="button" className={s.toolButton} onClick={onClose} title={t("Close")} aria-label={t("Close developer tools")}>
            <X size={15} />
          </button>
        </div>
      </div>
      <DeviceToolbar session={session} />
      {state === "failed" ? (
        <Empty>
          {t("Could not attach to this tab.")} <span className={s.dim}>{session.error}</span>
        </Empty>
      ) : state === "attaching" ? (
        <Empty>{t("Connecting…")}</Empty>
      ) : (
        <div className={s.panes}>
          {[...visited].map((id) => (
            <div key={id} className={s.paneBox} hidden={pane !== id}>
              {paneView(id)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
