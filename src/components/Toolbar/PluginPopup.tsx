import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { PluginButtonView, closePluginPopup, openPluginPopup } from "../../lib/tauriApi";
import { PluginFrame } from "../../plugin-page/PluginFrame";
import { setChromeOverlayOpen } from "../../lib/chromeOverlay";
import { chromeHeightFor } from "../../lib/chromeMetrics";
import { localizedTitle } from "../../lib/usePluginUi";
import { useTabSystem } from "../../state/useTabSystem";
import { PluginButton, PluginButtonIcon } from "./PluginButtons";
import { PluginViewButton } from "./PluginView";
import styles from "./PluginPopup.module.css";

const OVERLAY_ID = "pluginPopup";
const GAP_PX = 6;
const EDGE_PX = 8;
const WIDTH_PX = 380;
const HEIGHT_PX = 460;

interface Placement {
  left: number;
  top: number;
  height: number;
}

/** What identifies the theme the chrome is wearing, so the framed page is sent
 * new colours when it changes. */
function currentThemeKey(): string {
  const root = document.documentElement;
  return `${root.getAttribute("data-theme") ?? ""}|${root.style.cssText}`;
}

interface PluginPopupButtonProps {
  pluginId: string;
  button: PluginButtonView;
  className: string;
  /** Where the panel opens: under the button, or to the right of the sidebar
   * when the button lives in it. */
  direction?: "down" | "right";
  /** Draw the title next to the icon (the sidebar's rows have room for it). */
  showLabel?: boolean;
}

/**
 * A plugin's button that shows the plugin's own page in a panel beside it
 * instead of in a tab. The panel is drawn by the chrome and reaches over the
 * page by cutting a notch in it, as the tool shelf does. The page itself is the
 * same sandboxed frame a tab shows (see `PluginFrame`); the window tells Rust
 * which plugin the panel belongs to, and only that plugin's page commands are
 * answered for it while it is open.
 */
export function PluginPopupButton({
  pluginId,
  button,
  className,
  direction = "down",
  showLabel = false,
}: PluginPopupButtonProps) {
  const { settings } = useTabSystem();
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const [placement, setPlacement] = useState<Placement | null>(null);
  const [themeKey, setThemeKey] = useState(currentThemeKey);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const title = localizedTitle(button.title, button.titles);

  // Bumped on every open and close, so an `openPluginPopup` that was still in
  // flight when the panel was closed does not resurrect it afterwards.
  const openSeqRef = useRef(0);

  function close() {
    openSeqRef.current += 1;
    setOpen(false);
    setReady(false);
    setPlacement(null);
    void closePluginPopup().catch(() => {});
  }
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });

  function toggle() {
    if (open) {
      close();
      return;
    }
    const seq = ++openSeqRef.current;
    setOpen(true);
    openPluginPopup(pluginId)
      .then(() => {
        if (openSeqRef.current === seq) setReady(true);
        else void closePluginPopup().catch(() => {});
      })
      .catch(() => {
        if (openSeqRef.current === seq) setOpen(false);
      });
  }

  // Closed by a press outside, Escape, or the chrome losing focus to the page.
  // A press inside the framed page also takes focus off this document, so a
  // blur that lands in the frame does not count.
  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: PointerEvent) {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      closeRef.current();
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") closeRef.current();
    }
    function onBlur() {
      window.setTimeout(() => {
        const active = document.activeElement;
        if (active instanceof HTMLIFrameElement && panelRef.current?.contains(active)) return;
        closeRef.current();
      }, 0);
    }
    window.addEventListener("blur", onBlur);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  // The theme is applied to <html> by the chrome's own theme hook; watch it.
  useEffect(() => {
    if (!open) return;
    setThemeKey(currentThemeKey());
    const observer = new MutationObserver(() => setThemeKey(currentThemeKey()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style"] });
    return () => observer.disconnect();
  }, [open]);

  // Under the button (or beside the sidebar), kept inside the window. The
  // panel reaches over the area the page normally covers, so its rectangle is
  // registered and the page is cut away behind it.
  useLayoutEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const chromeHeight = chromeHeightFor(settings.tabLayout, {
      showBookmarksBar: settings.showBookmarksBar,
      compactUi: settings.compactUi,
    });
    let left: number;
    let top: number;
    let height: number;
    if (direction === "right") {
      const sidebarRight = document.querySelector("[data-sidebar]")?.getBoundingClientRect().right ?? rect.right;
      left = Math.min(sidebarRight + GAP_PX, window.innerWidth - WIDTH_PX - EDGE_PX);
      height = Math.min(HEIGHT_PX, window.innerHeight - chromeHeight - GAP_PX - EDGE_PX);
      top = Math.max(chromeHeight + GAP_PX, Math.min(rect.top, window.innerHeight - height - EDGE_PX));
    } else {
      left = Math.max(EDGE_PX, Math.min(rect.left, window.innerWidth - WIDTH_PX - EDGE_PX));
      top = rect.bottom + GAP_PX;
      height = Math.min(HEIGHT_PX, window.innerHeight - top - EDGE_PX);
    }
    setPlacement({ left, top, height });
    setChromeOverlayOpen(OVERLAY_ID, {
      extraTop: top + height - chromeHeight,
      top: direction === "right" ? top : 0,
      radius: 12,
      left,
      right: left + WIDTH_PX,
    });
    return () => setChromeOverlayOpen(OVERLAY_ID, false);
  }, [open, direction, settings.tabLayout, settings.showBookmarksBar, settings.compactUi]);

  // The window forgets the panel when this button goes away.
  useEffect(
    () => () => {
      void closePluginPopup().catch(() => {});
    },
    [],
  );

  if (button.hidden) return null;

  return (
    <div className={styles.root} ref={rootRef}>
      <button
        ref={triggerRef}
        className={className}
        title={title}
        aria-label={title}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={button.disabled}
        onClick={toggle}
      >
        <PluginButtonIcon pluginId={pluginId} icon={button.icon} />
        {showLabel && <span>{title}</span>}
      </button>

      {open &&
        placement &&
        createPortal(
          <div
            ref={panelRef}
            className={styles.panel}
            role="dialog"
            aria-label={title}
            style={{ left: placement.left, top: placement.top, width: WIDTH_PX, height: placement.height }}
          >
            {ready && <PluginFrame pluginId={pluginId} themeKey={themeKey} />}
          </div>,
          document.body,
        )}
    </div>
  );
}

/** A plugin's button ahead of the tabs: a panel when the plugin asks for one,
 * otherwise a plain button that runs its command. */
export function PluginStartButton(props: PluginPopupButtonProps) {
  if (props.button.action === "popup") return <PluginPopupButton {...props} />;
  if (props.button.action === "view") {
    return (
      <PluginViewButton
        pluginId={props.pluginId}
        button={props.button}
        className={props.className}
        showLabel={props.showLabel}
      />
    );
  }
  return (
    <PluginButton pluginId={props.pluginId} button={props.button} className={props.className} />
  );
}
