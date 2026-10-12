import { useEffect, useRef } from "react";
import { Volume2 } from "lucide-react";
import { showOverlay, hideOverlay } from "../../lib/tauriApi";
import { useOverlayOpen } from "../../lib/overlayState";
import { OVERLAY_GAP_PX } from "../../lib/overlayGap";
import { MEDIA_PANEL_WIDTH, mediaPanelHeight } from "../../lib/mediaPanelLayout";
import styles from "./OverflowMenu.module.css";
import { t } from "../../i18n";

const KIND = "media";

/**
 * Opens the list of tabs making sound. Absent from the toolbar entirely
 * until there is one — the answer to "where is that coming from?" only needs
 * to exist while something is playing, and a permanently-parked speaker icon
 * would be one more thing to look past the rest of the time.
 *
 * Stays visible once a tab has played and been paused (`mediaTabIds`, not
 * `audibleTabIds`), so pausing from the panel doesn't pull the button out
 * from under the pointer that just opened it.
 */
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

  // Closes itself when the last of them goes away (the tab was closed, or it
  // navigated to something silent), rather than leaving a panel open over a
  // list that is now empty.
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
      // Collapsed height; `MediaPanel` grows the window itself when a row is
      // expanded.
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
      // Accented only while something is actually audible: the button
      // outlives the sound, and a lit icon over silence says the wrong thing.
      data-active={audibleTabCount > 0 || undefined}
    >
      <Volume2 size={15} strokeWidth={2.25} />
    </button>
  );
}
