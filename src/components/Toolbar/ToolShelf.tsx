import { ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Download, Languages, LayoutGrid, PictureInPicture2, Puzzle, Volume2 } from "lucide-react";
import { setChromeOverlayOpen } from "../../lib/chromeOverlay";
import { hideOverlay } from "../../lib/tauriApi";
import { useAnyOverlayOpen } from "../../lib/overlayState";
import { chromeHeightFor } from "../../lib/chromeMetrics";
import { AnyToolId, ToolId, beginToolDrag, useToolDrag } from "../../lib/toolbarShelf";
import { useTabSystem } from "../../state/useTabSystem";
import menuStyles from "./OverflowMenu.module.css";
import styles from "./ToolShelf.module.css";
import { t } from "../../i18n";

const OVERLAY_ID = "toolShelf";
const GAP_PX = 6;
const EDGE_PX = 8;

/** The icon a tool wears while it is being dragged. */
function ToolGlyph({ id }: { id: ToolId }) {
  switch (id) {
    case "downloads":
      return <Download size={15} strokeWidth={2.25} />;
    case "extensions":
      return <Puzzle size={15} strokeWidth={2.25} />;
    case "translate":
      return <Languages size={15} strokeWidth={2.25} />;
    case "split":
      return <LayoutGrid size={15} strokeWidth={2.25} />;
    case "pip":
      return <PictureInPicture2 size={15} strokeWidth={2.25} />;
    case "media":
      return <Volume2 size={15} strokeWidth={2.25} />;
  }
}

interface ToolShelfProps {
  /** The tools that are on the shelf right now (available and not pinned). */
  items: readonly AnyToolId[];
  renderTool: (id: AnyToolId) => ReactNode;
  /** The icon a plugin's button wears while it is dragged. */
  renderPluginGlyph: (id: AnyToolId) => ReactNode;
  /** Something behind the chevron is doing something: sound, a split layout. */
  active: boolean;
  /** Where the panel opens: under the chevron on the horizontal toolbar, or
   * to the right of the sidebar, level with the chevron, when the buttons live
   * in the sidebar's strip. */
  direction?: "down" | "right";
}

/**
 * The chevron beside the "more" button and the little panel it opens, holding
 * the tools that were moved off the toolbar. Tools are dragged out of it onto
 * the toolbar (see `lib/toolbarShelf.ts`), and back onto the chevron.
 *
 * The panel is drawn by the chrome itself, not by the overlay window: the tools
 * inside it are the same buttons the toolbar uses, and they open overlays of
 * their own, which a panel living in the overlay could not host. It reaches
 * over the page by cutting a notch in it, as the tab previews do.
 */
export function ToolShelf({ items, renderTool, renderPluginGlyph, active, direction = "down" }: ToolShelfProps) {
  const { settings } = useTabSystem();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // Set when a tool pressed in the panel may have opened something in the
  // overlay – see the effect on `overlayOpen` below.
  const openedFromShelfRef = useRef(false);
  const [placement, setPlacement] = useState<{ left: number; top: number } | null>(null);
  const drag = useToolDrag();

  // Closing forgets where the panel was, so the next opening is measured again
  // before it is shown.
  const setShelfOpen = (value: boolean) => {
    if (!value) setPlacement(null);
    setOpen(value);
  };

  // A tool carried toward the chevron opens the shelf, so there is somewhere
  // visible to drop it.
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
    // Pressing a tool is the end of the visit: it closes the shelf, and
    // whatever it opens takes over. Not after a drag, which swallows its own
    // click before it gets here.
    function onPanelClick() {
      // Whatever the tool opens in the overlay is now this shelf's to close:
      // the tool's own button goes away with the panel, and with it the
      // click-outside handler it carries.
      openedFromShelfRef.current = true;
      window.setTimeout(() => {
        setPlacement(null);
        setOpen(false);
      }, 0);
    }
    // A click into the page never reaches this document – the page is another
    // native window – but the chrome loses focus to it, and that is the signal.
    function onBlur() {
      setPlacement(null);
      setOpen(false);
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

  // A panel a shelf tool opened (tabs with sound, the split picker) is closed
  // by a click anywhere else in the chrome, or Escape – the same as when the
  // tool is pressed on the toolbar. Only for panels opened from here: a tool on
  // the toolbar still looks after its own.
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

  // Under the chevron, its right edge on the chevron's, kept inside the window.
  // Before paint, so the panel is never drawn once at the wrong place.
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
    });
    let left: number;
    let top: number;
    if (direction === "right") {
      // Beside the sidebar, its bottom edge level with the chevron's and never
      // higher than the page's top: the strip sits at the foot of the sidebar,
      // with no room under it.
      const sidebarRight = document.querySelector("[data-sidebar]")?.getBoundingClientRect().right ?? rect.right;
      left = Math.min(sidebarRight + GAP_PX, window.innerWidth - width - EDGE_PX);
      top = Math.max(chromeHeight + GAP_PX, Math.min(rect.bottom - height, window.innerHeight - height - EDGE_PX));
    } else {
      left = Math.max(EDGE_PX, Math.min(rect.right - width, window.innerWidth - width - EDGE_PX));
      top = rect.bottom + GAP_PX;
    }
    setPlacement({ left, top });

    // The panel hangs over the area the page normally covers: register its
    // rectangle so the page is cut away behind it. Level with the toolbar the
    // notch starts at the panel itself; beside the sidebar there is no toolbar
    // above it, so it starts at the panel's own top there too.
    setChromeOverlayOpen(OVERLAY_ID, {
      extraTop: top + height - chromeHeight,
      top: direction === "right" ? top : 0,
      radius: parseFloat(getComputedStyle(panel).borderTopLeftRadius) || 0,
      left,
      right: left + width,
    });
    return () => setChromeOverlayOpen(OVERLAY_ID, false);
  }, [open, direction, items.length, settings.tabLayout, settings.showBookmarksBar, settings.compactUi]);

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
              // Measured once before it is shown, so it is not drawn at the
              // corner of the window for a frame.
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
