import { createPortal } from "react-dom";
import {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Loader2, MoonStar, Pin, VenetianMask, Volume2, VolumeX, X } from "lucide-react";
import { TabInfo, hideOverlay, hideOverlayIf, isInternalPageUrl, showOverlay } from "../../lib/ipcApi";
import { requestFreshIfStale, useThumbnail } from "../../lib/thumbnailService";
import { isPendingTabId } from "../../lib/pendingTabs";
import { chromeHeightFor } from "../../lib/chromeMetrics";
import { cursorPosition, getCurrentWindow } from "@ipc/window";
import { useAnyOverlayOpen, useTabContextMenuOpenFor } from "../../lib/overlayState";
import { OVERLAY_GAP_PX } from "../../lib/overlayGap";
import { useTabSystem } from "../../state/useTabSystem";
import { Favicon } from "./Favicon";
import { TabPreview } from "./TabPreview";
import styles from "./TabCard.module.css";
import { t, tabTitle } from "../../i18n";

const FRESH_CARD_MS = 800;
const CAPTURE_DWELL_MS = 250;
const OPEN_DELAY_MS = 90;
const SWEEP_OPEN_DELAY_MS = 40;
let lastPreviewClosedAt = -Infinity;
let activePreviewCloser: (() => void) | null = null;
let pendingPreviewHide = 0;
const LEAVE_GRACE_MS = 90;
let lastTabClosedAt = -Infinity;
const CLOSE_QUIET_MS = 700;
const CONTEXT_MENU_WIDTH = 190;
const CONTEXT_MENU_ITEM_HEIGHT = 28;
const CONTEXT_MENU_PADDING = 16;
const GROUP_ROW_HEIGHT = 26;
const NEW_GROUP_BLOCK_HEIGHT = 78;
const PREVIEW_GAP_PX = OVERLAY_GAP_PX;
const VIEWPORT_MARGIN_PX = OVERLAY_GAP_PX;

interface TabCardProps {
  tab: TabInfo;
  onSelect: () => void;
  onClose: () => void;
  rowClassName: string;
  titleClassName: string;
  closeButtonClassName: string;
  previewDirection?: "down" | "right";
}

export function TabCard({
  tab,
  onSelect,
  onClose: closeTab,
  rowClassName,
  titleClassName,
  closeButtonClassName,
  previewDirection = "down",
}: TabCardProps) {
  const {
    settings,
    loadingTabIds,
    pinnedTabIds,
    groups,
    activeTabId,
    suspendedTabIds,
    throttledTabIds,
    suspensionDisabledTabIds,
    splitView,
    tabs,
    mutedTabIds,
    toggleMuted,
    audibleTabIds,
    tabFavicons,
  } = useTabSystem();
  const suspended = suspendedTabIds.has(tab.id);
  const muted = mutedTabIds.has(tab.id);
  const audible = audibleTabIds.has(tab.id);
  const isPinned = pinnedTabIds.has(tab.id);
  const isActive = tab.id === activeTabId;
  const [expanded, setExpanded] = useState(false);
  const [mountedAt] = useState(() => performance.now());
  const mountedAtRef = useRef(mountedAt);
  const hoverArmedRef = useRef(false);
  const middleDownRef = useRef(false);
  const middleClosedAtRef = useRef(0);
  const openTimerRef = useRef<number>(0);
  const leaveTimerRef = useRef<number>(0);
  const sweepOpenRef = useRef(false);
  const [collapse] = useState(() => {
    const close = () => {
      window.clearTimeout(leaveTimerRef.current);
      if (activePreviewCloser === close) activePreviewCloser = null;
      setExpanded(false);
    };
    return close;
  });
  function isSweeping() {
    return activePreviewCloser !== null || performance.now() - lastPreviewClosedAt < 300;
  }
  function openAfterDelay() {
    window.clearTimeout(openTimerRef.current);
    window.clearTimeout(leaveTimerRef.current);
    openTimerRef.current = window.setTimeout(
      () => {
        sweepOpenRef.current = isSweeping();
        const previous = activePreviewCloser;
        activePreviewCloser = collapse;
        if (previous && previous !== collapse) previous();
        setExpanded(true);
      },
      isSweeping() ? SWEEP_OPEN_DELAY_MS : OPEN_DELAY_MS,
    );
  }
  useEffect(
    () => () => {
      window.clearTimeout(openTimerRef.current);
      window.clearTimeout(leaveTimerRef.current);
      if (activePreviewCloser === collapse) activePreviewCloser = null;
    },
    [collapse],
  );
  function onClose() {
    lastTabClosedAt = performance.now();
    window.clearTimeout(openTimerRef.current);
    hoverArmedRef.current = false;
    collapse();
    closeTab();
  }
  const [rect, setRect] = useState<DOMRect | null>(null);
  const thumbnail = useThumbnail(tab.id);
  const throttleLevel = throttledTabIds.get(tab.id) ?? 0;
  const geometryRef = useRef<{ left: number; top: number; width: number; height: number } | null>(null);
  const [placement, setPlacement] = useState<CSSProperties>({});
  const anchorRef = useRef<HTMLDivElement>(null);
  const portalRef = useRef<HTMLDivElement>(null);
  const loading = loadingTabIds.has(tab.id) || isPendingTabId(tab.id);
  const blinkWhileLoading = loading && settings.tabLayout === "vertical";
  const contextMenuOpen = useTabContextMenuOpenFor(tab.id);
  const overlayOpen = useAnyOverlayOpen();
  const previewOpen = expanded && !overlayOpen;

  useEffect(() => {
    if (!contextMenuOpen) return;
    function handleOutsideClick() {
      void hideOverlay();
    }
    document.addEventListener("click", handleOutsideClick, true);
    return () => document.removeEventListener("click", handleOutsideClick, true);
  }, [contextMenuOpen]);

  useLayoutEffect(() => {
    if (!previewOpen) return;
    function updateRect() {
      if (anchorRef.current) setRect(anchorRef.current.getBoundingClientRect());
    }
    updateRect();
    window.addEventListener("resize", updateRect);
    return () => window.removeEventListener("resize", updateRect);
  }, [previewOpen]);

  useEffect(() => {
    if (!previewOpen) return;
    if (!settings.autoRefreshPreviews) return;
    const timer = window.setTimeout(() => requestFreshIfStale(tab.id), CAPTURE_DWELL_MS);
    return () => window.clearTimeout(timer);
  }, [previewOpen, tab.id, settings.autoRefreshPreviews]);

  const overlayId = `tabPreview-${tab.renderKey ?? tab.id}`;

  useLayoutEffect(() => {
    if (!rect || !previewOpen) return;
    const el = portalRef.current;
    if (!el) return;

    const width = el.offsetWidth || settings.previewWidth;
    const height = el.offsetHeight || 200;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const chromeHeight = chromeHeightFor(settings.tabLayout, {
      showBookmarksBar: settings.showBookmarksBar,
      compactUi: settings.compactUi,
      sidebarCollapsed: settings.sidebarCollapsed,
    });

    let left: number;
    let top: number;

    if (previewDirection === "right") {
      const sidebarRight = document.querySelector("[data-sidebar]")?.getBoundingClientRect().right ?? rect.right;
      left = sidebarRight + PREVIEW_GAP_PX;
      if (left + width > vw - VIEWPORT_MARGIN_PX) {
        left = rect.left - width - PREVIEW_GAP_PX;
      }
      top = Math.min(rect.top, vh - height - VIEWPORT_MARGIN_PX);
    } else {
      left = rect.left;
      top = Math.max(rect.bottom + PREVIEW_GAP_PX, chromeHeight + PREVIEW_GAP_PX);
      if (top + height > vh - VIEWPORT_MARGIN_PX) {
        top = rect.top - height - PREVIEW_GAP_PX;
      }
    }

    left = Math.min(Math.max(left, VIEWPORT_MARGIN_PX), vw - width - VIEWPORT_MARGIN_PX);
    top = Math.max(top, VIEWPORT_MARGIN_PX);

    setPlacement({ left, top });
    geometryRef.current = { left, top, width, height };
    showPreviewLayer(geometryRef.current);

    el.style.setProperty(
      "--preview-anim-ms",
      sweepOpenRef.current ? "0ms" : `${settings.previewAnimationSpeedMs}ms`,
    );

    return () => {
      lastPreviewClosedAt = performance.now();
    };
  }, [
    rect,
    previewOpen,
    previewDirection,
    settings.previewWidth,
    settings.tabLayout,
    settings.showBookmarksBar,
    settings.compactUi,
    overlayId,
  ]);

  function showPreviewLayer(geometry: { left: number; top: number; width: number; height: number }) {
    window.clearTimeout(pendingPreviewHide);
    void showOverlay("tab-preview", geometry, {
      tab,
      loading,
      thumbnailUrl: thumbnail?.dataUrl ?? null,
      showUrl: settings.showUrlInPreview,
      showMemory: settings.showMemoryUsage,
      throttleLevel,
    });
  }

  useEffect(() => {
    if (previewOpen && geometryRef.current) showPreviewLayer(geometryRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.title, tab.url, loading, thumbnail?.dataUrl, throttleLevel, settings.showUrlInPreview, settings.showMemoryUsage]);

  useEffect(() => {
    if (!previewOpen) return;
    return () => {
      window.clearTimeout(pendingPreviewHide);
      pendingPreviewHide = window.setTimeout(() => void hideOverlayIf("tab-preview"), 80);
    };
  }, [previewOpen]);

  useEffect(() => {
    if (!previewOpen) return;
    let cancelled = false;
    const appWindow = getCurrentWindow();
    const inside = (el: HTMLElement | null, x: number, y: number) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return x >= r.left - 4 && x <= r.right + 4 && y >= r.top - 4 && y <= r.bottom + 4;
    };
    const timer = window.setInterval(() => {
      void Promise.all([cursorPosition(), appWindow.innerPosition()])
        .then(([cursor, origin]) => {
          if (cancelled) return;
          const x = (cursor.x - origin.x) / window.devicePixelRatio;
          const y = (cursor.y - origin.y) / window.devicePixelRatio;
          if (!inside(anchorRef.current, x, y) && !inside(portalRef.current, x, y)) collapse();
        })
        .catch(() => {});
    }, 150);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [previewOpen, collapse]);

  function handleContextMenu(e: ReactMouseEvent<HTMLDivElement>) {
    e.preventDefault();
    if (contextMenuOpen) {
      void hideOverlay();
      return;
    }
    const groupId = groups.find((g) => g.tabIds.includes(tab.id))?.id ?? null;
    const groupRows = groupId === null ? Math.min(groups.length, 5) * GROUP_ROW_HEIGHT + NEW_GROUP_BLOCK_HEIGHT : 0;
    const canBookmark = !isInternalPageUrl(tab.url);
    const inSplit = splitView.paneTabIds.includes(tab.id);
    const frontPrivate = tabs.find((t) => t.id === activeTabId)?.incognito === true;
    const canSplit = inSplit || (!isActive && !tab.incognito && !frontPrivate);
    const canDetach = tabs.length > 1;
    const suspendable = !isActive && !suspended;
    const itemCount = 9 + (canBookmark ? 1 : 0) + (suspendable ? 1 : 0) + (canSplit ? 1 : 0) + (canDetach ? 1 : 0);
    const contextMenuHeight = itemCount * CONTEXT_MENU_ITEM_HEIGHT + CONTEXT_MENU_PADDING;
    const menuHeight = contextMenuHeight + groupRows;
    void showOverlay(
      "tab-context",
      {
        left: Math.max(VIEWPORT_MARGIN_PX, Math.min(e.clientX, window.innerWidth - CONTEXT_MENU_WIDTH - VIEWPORT_MARGIN_PX)),
        top: Math.max(VIEWPORT_MARGIN_PX, Math.min(e.clientY, window.innerHeight - menuHeight - VIEWPORT_MARGIN_PX)),
        width: CONTEXT_MENU_WIDTH,
        height: menuHeight,
      },
      {
        tabId: tab.id,
        url: tab.url,
        title: tabTitle(tab),
        pinned: pinnedTabIds.has(tab.id),
        groupId,
        groups: groups.map((g) => ({ id: g.id, name: g.name, color: g.color })),
        isActive,
        suspended,
        suspensionDisabled: suspensionDisabledTabIds.has(tab.id),
        muted,
        inSplit,
        canSplit,
        canDetach,
      },
    );
  }

  function handleKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    if (e.target !== e.currentTarget) return;
    switch (e.key) {
      case "Enter":
      case " ":
        e.preventDefault();
        onSelect();
        break;
      case "Delete":
        e.preventDefault();
        onClose();
        break;
      case "ArrowLeft":
      case "ArrowRight":
      case "ArrowUp":
      case "ArrowDown":
      case "Home":
      case "End": {
        const strip = e.currentTarget.closest("[role='tablist']");
        if (!strip) return;
        const vertical = strip.getAttribute("aria-orientation") === "vertical";
        if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !vertical) return;
        const rows = Array.from(strip.querySelectorAll<HTMLElement>("[role='tab']"));
        const current = rows.indexOf(e.currentTarget);
        if (current === -1) return;
        e.preventDefault();
        const forward = e.key === "ArrowRight" || e.key === "ArrowDown";
        const next =
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? rows.length - 1
              : (current + (forward ? 1 : -1) + rows.length) % rows.length;
        rows[next]?.focus();
        break;
      }
    }
  }

  return (
    <div
      className={styles.cardRoot}
      style={{ ["--preview-anim-ms" as string]: `${settings.previewAnimationSpeedMs}ms` }}
    >
      <div
        ref={anchorRef}
        className={rowClassName}
        role="tab"
        aria-selected={isActive}
        aria-label={tabTitle(tab) || t("New Tab")}
        tabIndex={isActive ? 0 : -1}
        data-tab-id={tab.id}
        data-suspended={suspended || undefined}
        onClick={onSelect}
        onMouseDown={(e) => {
          if (e.button !== 1 || !settings.middleClickClosesTab) return;
          e.preventDefault();
          middleDownRef.current = true;
        }}
        onMouseUp={(e) => {
          if (e.button !== 1 || !middleDownRef.current) return;
          middleDownRef.current = false;
          if (!settings.middleClickClosesTab) return;
          e.preventDefault();
          e.stopPropagation();
          middleClosedAtRef.current = performance.now();
          onClose();
        }}
        onAuxClick={(e) => {
          if (e.button !== 1 || !settings.middleClickClosesTab) return;
          e.preventDefault();
          e.stopPropagation();
          if (performance.now() - middleClosedAtRef.current < 400) return;
          onClose();
        }}
        onKeyDown={handleKeyDown}
        onContextMenu={handleContextMenu}
        onMouseEnter={() => {
          if (!settings.previewsEnabled || isPinned) return;
          if (
            performance.now() - mountedAtRef.current < FRESH_CARD_MS ||
            performance.now() - lastTabClosedAt < CLOSE_QUIET_MS
          ) {
            hoverArmedRef.current = true;
            return;
          }
          openAfterDelay();
        }}
        onMouseMove={(e) => {
          if (!hoverArmedRef.current || (e.movementX === 0 && e.movementY === 0)) return;
          hoverArmedRef.current = false;
          openAfterDelay();
        }}
        onMouseLeave={() => {
          hoverArmedRef.current = false;
          window.clearTimeout(openTimerRef.current);
          window.clearTimeout(leaveTimerRef.current);
          leaveTimerRef.current = window.setTimeout(collapse, LEAVE_GRACE_MS);
        }}
        title={suspended ? t("Suspended – click to reload") : undefined}
      >
        {loading && (
          <span className={styles.loadingBar} aria-hidden="true">
            <span className={styles.loadingBarFill} />
          </span>
        )}
        {loading && !blinkWhileLoading ? (
          <Loader2 size={14} className={styles.spinner} />
        ) : isPinned ? (
          <Pin size={15} strokeWidth={2.25} className={`${styles.pinIcon} ${blinkWhileLoading ? styles.loadingIcon : ""}`} aria-hidden="true" />
        ) : tab.incognito ? null : (
          <span className={[suspended ? styles.suspendedFavicon : "", blinkWhileLoading ? styles.loadingIcon : ""].filter(Boolean).join(" ") || undefined}>
            <Favicon url={tab.url} incognito={tab.incognito} iconUrl={tabFavicons.get(tab.id)} />
          </span>
        )}
        {suspended && (
          <MoonStar size={11} strokeWidth={2.25} className={styles.suspendedBadge} data-badge="suspended" />
        )}
        {tab.incognito && (
          <VenetianMask size={12} strokeWidth={2.25} className={`${styles.incognitoBadge} ${blinkWhileLoading ? styles.loadingIcon : ""}`} />
        )}
        {(muted || (audible && settings.showAudioStatus)) && (
          <button
            className={styles.muteBadge}
            onClick={(e) => {
              e.stopPropagation();
              toggleMuted(tab.id);
            }}
            title={muted ? t("Unmute tab") : t("Mute tab")}
            aria-label={muted ? t("Unmute tab") : t("Mute tab")}
          >
            {muted ? (
              <VolumeX size={11} strokeWidth={2.25} />
            ) : (
              <Volume2 size={11} strokeWidth={2.25} />
            )}
          </button>
        )}
        <span className={titleClassName + (suspended ? ` ${styles.suspendedTitle}` : "")}>
          {tabTitle(tab) || t("New Tab")}
        </span>
        {!isPinned && (
          <button
            className={closeButtonClassName}
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            title={t("Close tab")}
            aria-label={t("Close {0}", { 0: tabTitle(tab) || t("New Tab") })}
          >
            <X size={14} strokeWidth={2.25} />
          </button>
        )}
      </div>


      {settings.previewsEnabled &&
        rect &&
        createPortal(
          <div
            ref={portalRef}
            className={styles.portalPreview}
            data-expanded={previewOpen}
            style={{
              top: rect.bottom,
              left: rect.left,
              width: settings.previewWidth,
              ...placement,
              ["--preview-anim-ms" as string]: `${settings.previewAnimationSpeedMs}ms`,
            }}
          >
            <TabPreview tab={tab} loading={loading} visible={previewOpen} />
          </div>,
          document.body,
        )}
    </div>
  );
}
