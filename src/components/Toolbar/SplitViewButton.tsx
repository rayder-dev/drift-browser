import { useEffect, useRef } from "react";
import { LayoutGrid } from "lucide-react";
import { showOverlay, hideOverlay } from "../../lib/tauriApi";
import { useOverlayOpen } from "../../lib/overlayState";
import { OVERLAY_GAP_PX } from "../../lib/overlayGap";
import { GridLayout } from "../../lib/splitView";
import styles from "./OverflowMenu.module.css";
import { t } from "../../i18n";

const KIND = "grid-picker";
// Fixed content (six static rows), sized ahead of render — see
// GridPickerPanel, which fills exactly this box in the overlay webview.
// Room for the Russian labels on one line ("Разделение — 1 большой + 3");
// at 200px they wrapped and pushed the last item out of the window.
const MENU_WIDTH = 260;
const MENU_HEIGHT = 216;

export function SplitViewButton({ layout }: { layout: GridLayout }) {
  const open = useOverlayOpen(KIND);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function handleClick(e: MouseEvent) {
      if (triggerRef.current && !triggerRef.current.contains(e.target as Node)) {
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
    void showOverlay(KIND, {
      left: rect.right - MENU_WIDTH,
      top: rect.bottom + OVERLAY_GAP_PX,
      width: MENU_WIDTH,
      height: MENU_HEIGHT,
    }, { current: layout });
  }

  return (
    <button
      ref={triggerRef}
      className={styles.trigger}
      aria-haspopup="menu"
      aria-expanded={open}
      title={t("Split view")}
      onClick={toggle}
      data-active={layout !== "1x1" || undefined}
    >
      <LayoutGrid size={15} strokeWidth={2.25} />
    </button>
  );
}
