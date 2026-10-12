import { useEffect, useRef } from "react";
import { listen } from "../../lib/events";
import { MoreHorizontal } from "lucide-react";
import { showOverlay, hideOverlay, resizeOverlay } from "../../lib/tauriApi";
import { useOverlayOpen } from "../../lib/overlayState";
import { OVERLAY_GAP_PX } from "../../lib/overlayGap";
import { useDownloadActivity } from "../../lib/downloadActivity";
import { useTabSystem } from "../../state/useTabSystem";
import styles from "./OverflowMenu.module.css";

/** The menu needs about 440px at its usual spacing, plus a margin either side. */
const COMPACT_BELOW_PX = 520;
import { t } from "../../i18n";

const KIND = "overflow";
// Below this, the two-column grid (see OverflowMenuPanel) gets cramped —
// falls back to a fixed width anchored to the trigger's right edge, the
// same way this menu positioned itself before it spanned the toolbar.
const MENU_WIDTH_MIN = 320;
// Opening height, used only until the panel reports its real one. The
// overlay is a native window sized before it renders, so this number used
// to be the *final* height and had to be corrected by hand every time a row
// was added — and when it fell behind, the bottom of the menu was simply
// cut off (which is exactly what adding "Hidden bookmarks" did to "Print…"
// and "Save as PDF…"). The panel now measures itself and asks for the
// height it actually needs, so this only has to be close enough to avoid a
// visible resize on open.
// 398 is what the menu measured on the running browser
// (scripts/live-check.mjs), not a guess: opened at that height it does not
// need correcting, so there is nothing to see move.
const MENU_HEIGHT = 398;
/** What the private menu does without: Bookmarks, History, Reopen closed tab
 * and Saved articles leave the Library section one row long. Measured the
 * same way: 334 px of menu against 398. */
const PRIVATE_MENU_TRIM = 64;

/** Whether `url` is a website, rather than one of the browser's own pages:
 * only a website can be opened as an app or given a desktop shortcut. */
function isWebPage(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return (parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.hostname !== "tauri.localhost";
  } catch {
    return false;
  }
}

export function OverflowMenu() {
  const open = useOverlayOpen(KIND);
  const { tabs, activeTabId } = useTabSystem();
  const webPage = isWebPage(tabs.find((tab) => tab.id === activeTabId)?.url);
  const incognito = Boolean(tabs.find((tab) => tab.id === activeTabId)?.incognito);
  // `compact`: a window too short for the menu at its usual spacing. The rows
  // close up a little instead of the last one being pressed against the edge.
  const payload = { webPage, incognito, compact: window.innerHeight < COMPACT_BELOW_PX };
  const payloadRef = useRef(payload);
  useEffect(() => {
    payloadRef.current = payload;
  });
  const downloadActive = useDownloadActivity();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  // The geometry the overlay was last shown at, so a height correction can
  // re-show it in place instead of recomputing the anchors.
  const rectRef = useRef<{ left: number; top: number; width: number; height: number } | null>(null);
  // Where the overlay window's top edge actually is: `rectRef.top` is the spot
  // under the button, which the window leaves when it has to slide up.
  const placedTopRef = useRef(0);

  // The panel's own measurement, sent once it has rendered (see
  // OverflowMenuPanel). Ignored when it matches what the window already is,
  // which is what keeps this from re-showing itself in a loop.
  useEffect(() => {
    const unlisten = listen<{ height: number }>("overflow-menu-height", (event) => {
      const rect = rectRef.current;
      if (!rect) return;
      // Never taller than the window with a margin top and bottom: a menu that
      // runs off the screen is no better than one that is clipped. Not "the room
      // below the button" — opened from the bottom of the vertical sidebar
      // there is none, and the menu was cut short; `resize_overlay` moves it up
      // to fit instead.
      const available = window.innerHeight - 2 * OVERLAY_GAP_PX;
      const height = Math.min(Math.ceil(event.payload.height), available);
      // Where this height belongs: under the button when it fits there, else
      // slid up to leave the same 8px below as the window's top edge would. Set
      // outright rather than left wherever the estimate put it, which is what
      // made the margins differ from one opening to the next.
      const top = Math.max(OVERLAY_GAP_PX, Math.min(rect.top, window.innerHeight - height - OVERLAY_GAP_PX));
      if (Math.abs(height - rect.height) <= 1 && Math.abs(top - placedTopRef.current) <= 1) return;
      rectRef.current = { ...rect, height };
      placedTopRef.current = top;
      // Only the size and place change, in place. Showing the menu again for
      // this replayed its entrance (it rises into place from a few pixels
      // above): the menu was already up, and it visibly dropped a second time.
      // Width 0: the window keeps whatever width it has. The panel reports its
      // height at once when it opens, before the window has been widened to fit
      // the labels, and this used to put the window back to its first width –
      // its left edge stayed where the widening had moved it, so the menu ended
      // up left of its button, and further left with every reopening.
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
    // Spans the same width as the toolbar's own right-hand cluster (ads/
    // trackers indicator through the profile switcher) rather than just
    // hugging the "..." trigger, so the grid below (see OverflowMenuPanel)
    // has room to actually read as a grid instead of a squeezed single
    // column. Falls back to hugging the trigger if either anchor is
    // missing for some reason (shouldn't happen — both are unconditional
    // Toolbar children) or the span comes out too narrow to grid at all.
    const adblockRect = document
      .querySelector('[data-toolbar-anchor="ads-tracker"]')
      ?.getBoundingClientRect();
    const profileRect = document
      .querySelector('[data-toolbar-anchor="profile"]')
      ?.getBoundingClientRect();
    let left = adblockRect?.left ?? rect.right - MENU_WIDTH_MIN;
    const right = profileRect?.right ?? rect.right;
    const width = Math.max(right - left, MENU_WIDTH_MIN);
    // See ThemeSwitcher.tsx's toggle() for why this clamp exists — same
    // span logic, same off-window overflow risk on a narrower window.
    const maxRight = window.innerWidth - 8;
    if (left + width > maxRight) {
      left = Math.max(8, maxRight - width);
    }
    // A private tab's menu has fewer rows (see OverflowMenuPanel), so it opens
    // that much shorter instead of leaving a blank band under the last one.
    // The ordinary menu is untouched.
    rectRef.current = { left, top: rect.bottom + OVERLAY_GAP_PX, width, height: incognito ? MENU_HEIGHT - PRIVATE_MENU_TRIM : MENU_HEIGHT };
    // showOverlay slides a window that would run off the bottom up; this is
    // the same arithmetic, so the first correction can tell whether it moved.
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
        title={downloadActive ? t("More (downloading…)") : t("More")}
        onClick={toggle}
      >
        <MoreHorizontal size={16} strokeWidth={2.25} />
        {downloadActive && <span className={styles.downloadDot} />}
      </button>
    </div>
  );
}
