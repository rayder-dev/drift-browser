import { useEffect, useState } from "react";
import { cursorPosition, getCurrentWindow } from "@ipc/window";
import { BookmarksBar } from "./BookmarksBar";
import { BOOKMARKS_BAR_HEIGHT_PX } from "../../lib/chromeMetrics";
import { setChromeOverlayOpen } from "../../lib/chromeOverlay";
import { setBookmarksBarShown } from "../../lib/ipcApi";
import { useAnyOverlayOpen } from "../../lib/overlayState";
import { TAB_BOOKMARKED_EVENT, TAB_DRAG_EVENT } from "../../lib/bookmarkDrop";

const TRIGGER_PX = 4;
const POLL_MS = 120;
const OVERLAY_ID = "bookmarks-hover";

export function HoverBookmarksBar({
  left,
  onNavigate,
  onRunBookmarklet,
}: {
  left: number;
  onNavigate: (url: string) => void;
  onRunBookmarklet: (bookmarkId: string) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [held, setHeld] = useState(false);
  const overlayOpen = useAnyOverlayOpen();
  const open = hovered || dragging || held;

  useEffect(() => {
    let timer = 0;
    const hold = (ms: number) => {
      setHeld(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setHeld(false), ms);
    };
    const onDrag = (e: Event) => {
      const { active } = (e as CustomEvent<{ active: boolean }>).detail;
      setDragging(active);
      if (!active) hold(1500);
    };
    const onSaved = () => hold(3000);
    window.addEventListener(TAB_DRAG_EVENT, onDrag);
    window.addEventListener(TAB_BOOKMARKED_EVENT, onSaved);
    return () => {
      window.removeEventListener(TAB_DRAG_EVENT, onDrag);
      window.removeEventListener(TAB_BOOKMARKED_EVENT, onSaved);
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const appWindow = getCurrentWindow();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      void Promise.all([cursorPosition(), appWindow.innerPosition()])
        .then(([cursor, origin]) => {
          if (cancelled) return;
          const x = (cursor.x - origin.x) / window.devicePixelRatio;
          const y = (cursor.y - origin.y) / window.devicePixelRatio;
          const inWindow = x >= left && x <= window.innerWidth && y >= 0 && y <= window.innerHeight;
          setHovered((wasOpen) => {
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

  useEffect(() => {
    if (!open) return;
    void setBookmarksBarShown(true).catch(() => {});
    return () => void setBookmarksBarShown(false).catch(() => {});
  }, [open]);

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
        background: "var(--bg-panel)",
        display: "flex",
      }}
    >
      <BookmarksBar onNavigate={onNavigate} onRunBookmarklet={onRunBookmarklet} />
    </div>
  );
}
