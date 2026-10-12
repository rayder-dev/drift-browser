import { useEffect, useState } from "react";
import { cursorPosition, getCurrentWindow } from "@tauri-apps/api/window";
import { BookmarksBar } from "./BookmarksBar";
import { BOOKMARKS_BAR_HEIGHT_PX } from "../../lib/chromeMetrics";
import { setChromeOverlayOpen } from "../../lib/chromeOverlay";
import { useAnyOverlayOpen } from "../../lib/overlayState";

/** The strip along the top of the page that wakes the bar. */
const TRIGGER_PX = 4;
const POLL_MS = 120;
const OVERLAY_ID = "bookmarks-hover";

/**
 * The bookmarks bar of the vertical layout: no row of its own, it slides in over
 * the top of the page when the cursor touches the window's top edge and leaves
 * again once the cursor does.
 *
 * The page is a native webview above this document and swallows the mouse, so
 * the cursor is polled rather than listened for, and the bar is shown through a
 * notch cut in the page the way the tab preview is (see lib/chromeOverlay.ts).
 * While a menu of the bar is open the bar stays, since the menu is its own
 * window and the cursor is over that.
 */
export function HoverBookmarksBar({
  left,
  onNavigate,
  onRunBookmarklet,
}: {
  /** The sidebar's width: the bar covers the page, not the sidebar. */
  left: number;
  onNavigate: (url: string) => void;
  onRunBookmarklet: (bookmarkId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const overlayOpen = useAnyOverlayOpen();

  useEffect(() => {
    let cancelled = false;
    const appWindow = getCurrentWindow();
    const timer = window.setInterval(() => {
      void Promise.all([cursorPosition(), appWindow.innerPosition()])
        .then(([cursor, origin]) => {
          if (cancelled) return;
          const x = (cursor.x - origin.x) / window.devicePixelRatio;
          const y = (cursor.y - origin.y) / window.devicePixelRatio;
          const inWindow = x >= left && x <= window.innerWidth && y >= 0 && y <= window.innerHeight;
          setOpen((wasOpen) => {
            if (wasOpen) return overlayOpen || (inWindow && y <= BOOKMARKS_BAR_HEIGHT_PX + TRIGGER_PX);
            return inWindow && y <= TRIGGER_PX;
          });
        })
        .catch(() => {});
    }, POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [left, overlayOpen]);

  useEffect(() => {
    if (!open) return;
    setChromeOverlayOpen(OVERLAY_ID, {
      extraTop: BOOKMARKS_BAR_HEIGHT_PX,
      top: 0,
      left,
      right: window.innerWidth,
      radius: 0,
    });
    return () => setChromeOverlayOpen(OVERLAY_ID, false);
  }, [open, left]);

  if (!open) return null;
  return (
    <div
      style={{
        position: "fixed",
        top: 0,
        left,
        right: 0,
        height: BOOKMARKS_BAR_HEIGHT_PX,
        zIndex: 6,
        // The bar draws its own bottom line (BookmarksBar.module.css), inside
        // these same 36px.
        background: "var(--bg-panel)",
        display: "flex",
      }}
    >
      <BookmarksBar onNavigate={onNavigate} onRunBookmarklet={onRunBookmarklet} />
    </div>
  );
}
