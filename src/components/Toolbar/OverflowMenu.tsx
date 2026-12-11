import { useEffect, useRef } from "react";
import { listen } from "../../lib/events";
import { MoreHorizontal } from "lucide-react";
import { showOverlay, hideOverlay, resizeOverlay } from "../../lib/ipcApi";
import { useOverlayOpen } from "../../lib/overlayState";
import { OVERLAY_GAP_PX } from "../../lib/overlayGap";
import { useTabSystem } from "../../state/useTabSystem";
import styles from "./OverflowMenu.module.css";

const COMPACT_BELOW_PX = 520;
import { t } from "../../i18n";

const KIND = "overflow";
const MENU_WIDTH_MIN = 460;
const MENU_HEIGHT = 398;
const PRIVATE_MENU_TRIM = 64;

function isWebPage(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return (parsed.protocol === "https:" || parsed.protocol === "http:");
  } catch {
    return false;
  }
}

export function OverflowMenu() {
  const open = useOverlayOpen(KIND);
  const { tabs, activeTabId } = useTabSystem();
  const webPage = isWebPage(tabs.find((tab) => tab.id === activeTabId)?.url);
  const incognito = Boolean(tabs.find((tab) => tab.id === activeTabId)?.incognito);
  const payload = { webPage, incognito, compact: window.innerHeight < COMPACT_BELOW_PX };
  const payloadRef = useRef(payload);
  useEffect(() => {
    payloadRef.current = payload;
  });
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const rectRef = useRef<{ left: number; top: number; width: number; height: number } | null>(null);
  const placedTopRef = useRef(0);

  useEffect(() => {
    const unlisten = listen<{ height: number }>("overflow-menu-height", (event) => {
      const rect = rectRef.current;
      if (!rect) return;
      const available = window.innerHeight - 2 * OVERLAY_GAP_PX;
      const height = Math.min(Math.ceil(event.payload.height), available);
      const top = Math.max(OVERLAY_GAP_PX, Math.min(rect.top, window.innerHeight - height - OVERLAY_GAP_PX));
      if (Math.abs(height - rect.height) <= 1 && Math.abs(top - placedTopRef.current) <= 1) return;
      rectRef.current = { ...rect, height };
      placedTopRef.current = top;
      void resizeOverlay(0, height, false, top);
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    function handleClick(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        void hideOverlay();
      }
    }
    document.addEventListener("click", handleClick);
    return () => document.removeEventListener("click", handleClick);
  }, [open]);

  function toggle() {
    if (open) {
      void hideOverlay();
      return;
    }
    const rect = triggerRef.current!.getBoundingClientRect();
    const adblockRect = document
      .querySelector('[data-toolbar-anchor="ads-tracker"]')
      ?.getBoundingClientRect();
    const profileRect = document
      .querySelector('[data-toolbar-anchor="profile"]')
      ?.getBoundingClientRect();
    let left = adblockRect?.left ?? rect.right - MENU_WIDTH_MIN;
    const right = profileRect?.right ?? rect.right;
    const width = Math.max(right - left, MENU_WIDTH_MIN);
    const maxRight = window.innerWidth - 8;
    if (left + width > maxRight) {
      left = Math.max(8, maxRight - width);
    }
    rectRef.current = { left, top: rect.bottom + OVERLAY_GAP_PX, width, height: incognito ? MENU_HEIGHT - PRIVATE_MENU_TRIM : MENU_HEIGHT };
    placedTopRef.current =
      rectRef.current.top + rectRef.current.height > window.innerHeight
        ? Math.max(window.innerHeight - rectRef.current.height - 8, 8)
        : rectRef.current.top;
    void showOverlay(KIND, rectRef.current, payload);
  }

  return (
    <div className={styles.root} ref={rootRef}>
      <button
        ref={triggerRef}
        data-toolbar-anchor="more"
        className={styles.trigger}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t("More")}
        onClick={toggle}
      >
        <MoreHorizontal size={16} strokeWidth={2.25} />
      </button>
    </div>
  );
}
