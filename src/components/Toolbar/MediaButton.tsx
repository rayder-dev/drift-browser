import { useEffect, useRef } from "react";
import { Volume2 } from "lucide-react";
import { showOverlay, hideOverlay } from "../../lib/ipcApi";
import { useOverlayOpen } from "../../lib/overlayState";
import { OVERLAY_GAP_PX } from "../../lib/overlayGap";
import { MEDIA_PANEL_WIDTH, mediaPanelHeight } from "../../lib/mediaPanelLayout";
import styles from "./OverflowMenu.module.css";
import { t } from "../../i18n";

const KIND = "media";

export function MediaButton({
  mediaTabCount,
  audibleTabCount,
}: {
  mediaTabCount: number;
  audibleTabCount: number;
}) {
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

  useEffect(() => {
    if (open && mediaTabCount === 0) void hideOverlay();
  }, [open, mediaTabCount]);

  if (mediaTabCount === 0) return null;

  function toggle() {
    if (open) {
      void hideOverlay();
      return;
    }
    const rect = triggerRef.current!.getBoundingClientRect();
    void showOverlay(KIND, {
      left: rect.right - MEDIA_PANEL_WIDTH,
      top: rect.bottom + OVERLAY_GAP_PX,
      width: MEDIA_PANEL_WIDTH,
      height: mediaPanelHeight(mediaTabCount, false),
    });
  }

  return (
    <button
      ref={triggerRef}
      className={styles.trigger}
      aria-haspopup="menu"
      aria-expanded={open}
      title={audibleTabCount > 0 ? t("Tabs playing sound") : t("Tabs with media")}
      onClick={toggle}
      data-active={audibleTabCount > 0 || undefined}
    >
      <Volume2 size={15} strokeWidth={2.25} />
    </button>
  );
}
