import { ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Download, Languages, PictureInPicture2, Puzzle, Volume2 } from "lucide-react";
import { hideOverlay, setChromeRaised } from "../../lib/ipcApi";
import { useAnyOverlayOpen } from "../../lib/overlayState";
import { chromeHeightFor } from "../../lib/chromeMetrics";
import { AnyToolId, ToolId, beginToolDrag, useToolDrag } from "../../lib/toolbarShelf";
import { useTabSystem } from "../../state/useTabSystem";
import menuStyles from "./OverflowMenu.module.css";
import styles from "./ToolShelf.module.css";
import { t } from "../../i18n";

const GAP_PX = 6;
const EDGE_PX = 8;

function ToolGlyph({ id }: { id: ToolId }) {
  switch (id) {
    case "downloads":
      return <Download size={15} strokeWidth={2.25} />;
    case "extensions":
      return <Puzzle size={15} strokeWidth={2.25} />;
    case "translate":
      return <Languages size={15} strokeWidth={2.25} />;
    case "pip":
      return <PictureInPicture2 size={15} strokeWidth={2.25} />;
    case "media":
      return <Volume2 size={15} strokeWidth={2.25} />;
  }
}

interface ToolShelfProps {
  items: readonly AnyToolId[];
  renderTool: (id: AnyToolId) => ReactNode;
  renderPluginGlyph: (id: AnyToolId) => ReactNode;
  active: boolean;
  direction?: "down" | "right";
}

export function ToolShelf({ items, renderTool, renderPluginGlyph, active, direction = "down" }: ToolShelfProps) {
  const { settings } = useTabSystem();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const openedFromShelfRef = useRef(false);
  const [placement, setPlacement] = useState<{ left: number; top: number } | null>(null);
  const drag = useToolDrag();

  const setShelfOpen = (value: boolean) => {
    if (!value) setPlacement(null);
    setOpen(value);
  };

  const hoveringShelf = drag?.from === "toolbar" && drag.zone === "shelf";
  useEffect(() => {
    if (hoveringShelf) setOpen(true);
  }, [hoveringShelf]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: PointerEvent) {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setPlacement(null);
      setOpen(false);
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      setPlacement(null);
      setOpen(false);
    }
    function onPanelClick() {
      openedFromShelfRef.current = true;
      window.setTimeout(() => {
        setPlacement(null);
        setOpen(false);
      }, 0);
    }
    function onBlur() {
      window.setTimeout(() => {
        if (document.hasFocus()) return;
        setPlacement(null);
        setOpen(false);
      }, 50);
    }
    const panel = panelRef.current;
    panel?.addEventListener("click", onPanelClick);
    window.addEventListener("blur", onBlur);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      panel?.removeEventListener("click", onPanelClick);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const overlayOpen = useAnyOverlayOpen();
  useEffect(() => {
    if (!overlayOpen) {
      openedFromShelfRef.current = false;
      return;
    }
    if (!openedFromShelfRef.current) return;
    function onClick(e: MouseEvent) {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      void hideOverlay();
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") void hideOverlay();
    }
    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [overlayOpen]);

  useLayoutEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    const panel = panelRef.current;
    if (!trigger || !panel) return;
    const rect = trigger.getBoundingClientRect();
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    const chromeHeight = chromeHeightFor(settings.tabLayout, {
      showBookmarksBar: settings.showBookmarksBar,
      compactUi: settings.compactUi,
      sidebarCollapsed: settings.sidebarCollapsed,
    });
    let left: number;
    let top: number;
    if (direction === "right") {
      const sidebarRight = document.querySelector("[data-sidebar]")?.getBoundingClientRect().right ?? rect.right;
      left = Math.min(sidebarRight + GAP_PX, window.innerWidth - width - EDGE_PX);
      top = Math.max(chromeHeight + GAP_PX, Math.min(rect.bottom - height, window.innerHeight - height - EDGE_PX));
    } else {
      left = Math.max(EDGE_PX, Math.min(rect.right - width, window.innerWidth - width - EDGE_PX));
      top = rect.bottom + GAP_PX;
    }
    setPlacement({ left, top });

  }, [open, direction, items.length, settings.tabLayout, settings.showBookmarksBar, settings.compactUi, settings.sidebarCollapsed]);

  useEffect(() => {
    if (!open) return;
    void setChromeRaised(true);
    return () => void setChromeRaised(false);
  }, [open]);

  return (
    <div className={menuStyles.root} ref={rootRef} data-tool-zone="shelf">
      <button
        ref={triggerRef}
        className={menuStyles.trigger}
        aria-haspopup="true"
        aria-expanded={open}
        title={t("More tools")}
        data-active={active || undefined}
        onClick={() => setShelfOpen(!open)}
      >
        <ChevronDown size={16} strokeWidth={2.25} />
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            className={styles.panel}
            role="group"
            aria-label={t("More tools")}
            data-tool-zone="shelf"
            data-drop={hoveringShelf || undefined}
            style={{
              left: placement?.left ?? 0,
              top: placement?.top ?? 0,
              visibility: placement ? "visible" : "hidden",
            }}
          >
            {items.length === 0 ? (
              <div className={styles.empty}>{t("Everything is on the toolbar. Drag a tool here to tuck it away.")}</div>
            ) : (
              items.map((id) => (
                <span
                  key={id}
                  className={styles.tool}
                  onPointerDown={(e) => beginToolDrag(e, id, "shelf")}
                >
                  {renderTool(id)}
                </span>
              ))
            )}
          </div>,
          document.body,
        )}

      {drag &&
        createPortal(
          <div className={styles.ghost} style={{ left: drag.x + 10, top: drag.y + 10 }} data-over={drag.zone ?? undefined}>
            {drag.id.startsWith("plugin:") ? renderPluginGlyph(drag.id) : <ToolGlyph id={drag.id as ToolId} />}
          </div>,
          document.body,
        )}
    </div>
  );
}
