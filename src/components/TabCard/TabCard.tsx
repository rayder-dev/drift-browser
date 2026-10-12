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
import { Loader2, MoonStar, VenetianMask, Volume2, VolumeX, X } from "lucide-react";
import { TabInfo, hideOverlay, isInternalPageUrl, showOverlay } from "../../lib/tauriApi";
import { requestFreshIfStale } from "../../lib/thumbnailService";
import { isPendingTabId } from "../../lib/pendingTabs";
import { chromeHeightFor } from "../../lib/chromeMetrics";
import { setChromeOverlayOpen } from "../../lib/chromeOverlay";
import { cursorPosition, getCurrentWindow } from "@tauri-apps/api/window";
import { useAnyOverlayOpen, useTabContextMenuOpenFor } from "../../lib/overlayState";
import { OVERLAY_GAP_PX } from "../../lib/overlayGap";
import { useTabSystem } from "../../state/useTabSystem";
import { Favicon } from "./Favicon";
import { TabPreview } from "./TabPreview";
import styles from "./TabCard.module.css";
import { t, tabTitle } from "../../i18n";

// Fixed content, sized ahead of render — see TabContextMenuPanel, which
// fills exactly this box in the overlay webview (its native size is set
// once, here, when the menu opens — it can't grow later if the in-panel
// "Add to group" flyout expands, so handleContextMenu pads the requested
// height by however many group rows plus the new-group creator that flyout
// could show).
/** How long after a card first appears a pointer already over it does not
 * count as hovering it — see `mountedAtRef`. */
const FRESH_CARD_MS = 800;
/** How long the pointer rests on a tab before its preview is re-captured. */
const CAPTURE_DWELL_MS = 250;
/** Hover intent: the first preview waits for the pointer to rest on the tab;
 *  one opened while sweeping from a neighbour waits only briefly, so a fast
 *  pass opens nothing and a slow one follows the pointer. */
const OPEN_DELAY_MS = 90;
const SWEEP_OPEN_DELAY_MS = 40;
/** When a tab preview last closed, shared across cards: a preview opening
 *  right after another closed is the pointer sweeping over the strip. */
let lastPreviewClosedAt = -Infinity;
/** Closer of the preview currently on screen. A card that opens shuts this one
 *  in the same render, so sweeping across tabs hands the preview over with no
 *  empty frame (and no two cards at once) in between. */
let activePreviewCloser: (() => void) | null = null;
/** How long a preview lingers after the pointer leaves its tab – long enough
 *  for the neighbour's card to take over, short enough to feel like a close. */
const LEAVE_GRACE_MS = 90;
/** When a tab was last closed from the strip. Closing slides the neighbours
 *  under a pointer that has not moved, and each one opened and shut its
 *  preview as it passed – the flicker while closing tabs in a row. */
let lastTabClosedAt = -Infinity;
const CLOSE_QUIET_MS = 700;
const CONTEXT_MENU_WIDTH = 190;
// Approximate per-item height (padding 7+7 + line-height) + 16px menu padding.
const CONTEXT_MENU_ITEM_HEIGHT = 28;
const CONTEXT_MENU_PADDING = 16;
// URLs for which the bookmark item is not shown (mirrors TabContextMenuPanel).
const GROUP_ROW_HEIGHT = 26;
// The "new group" creator (name input + color swatch row) inside the
// flyout — a fixed block, always shown alongside the existing-groups list
// whenever the flyout is open.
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
  /** Which side the floating preview opens toward — down for the horizontal
   * tab bar, right for the vertical sidebar list. */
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
    suspensionDisabledTabIds,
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
  // A card that appears under a pointer that has not moved is not being
  // hovered on purpose: a tab opened with "+" lands right where the button
  // was, and its preview popped open over the new page as it was drawn.
  // Such a card waits for the pointer to actually move before opening.
  const [mountedAt] = useState(() => performance.now());
  const mountedAtRef = useRef(mountedAt);
  const hoverArmedRef = useRef(false);
  const openTimerRef = useRef<number>(0);
  const leaveTimerRef = useRef<number>(0);
  const sweepOpenRef = useRef(false);
  // Stable identity: it is what `activePreviewCloser` is compared against.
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
  // Position only — deliberately *not* width. This is spread over the
  // portal's inline style below, so anything in here wins over the
  // `width: settings.previewWidth` set there. It used to carry the measured
  // width too, which quietly latched the preview at whatever size it had
  // when it first opened: changing the Preview size slider re-rendered with
  // the new width, the old `placement.width` overrode it, and the effect
  // below then measured that same old width straight back into state. The
  // size only ever caught up when the preview was unmounted and rebuilt —
  // which is why it appeared to need a reload or a tab close to take effect.
  const [placement, setPlacement] = useState<CSSProperties>({});
  const anchorRef = useRef<HTMLDivElement>(null);
  const portalRef = useRef<HTMLDivElement>(null);
  // A placeholder tab is a site being opened whose webview is still coming up:
  // Rust has not announced a load yet, but the tab should already look busy.
  const loading = loadingTabIds.has(tab.id) || isPendingTabId(tab.id);
  // Whether *this* tab's own right-click menu is the one currently showing
  // in the overlay webview — used both to toggle it closed on a second
  // right-click and to close it on any other click, since the overlay
  // previously had no way to dismiss itself short of picking one of its own
  // menu items.
  const contextMenuOpen = useTabContextMenuOpenFor(tab.id);
  // Every dropdown in this browser lives in a separate native overlay
  // webview stacked above the main window, and this preview is ordinary
  // main-window chrome — so while one is open the preview cannot be drawn
  // above it, only under it. Hovering a tab with the address-bar
  // suggestions open put a half-covered card on screen and cut a notch in
  // the content webview for a region nobody could see. It waits instead.
  const overlayOpen = useAnyOverlayOpen();
  const previewOpen = expanded && !overlayOpen;

  useEffect(() => {
    if (!contextMenuOpen) return;
    function handleOutsideClick() {
      void hideOverlay();
    }
    // Capture phase: the overlay is a separate native webview, so a click
    // landing on this tab's own row never reaches it either way — there's
    // no click target to exclude here, unlike OverflowMenu's own
    // click-outside handler.
    document.addEventListener("click", handleOutsideClick, true);
    return () => document.removeEventListener("click", handleOutsideClick, true);
  }, [contextMenuOpen]);

  // Before paint: measured in a plain effect, a card reopened on a tab that
  // had moved since the last hover was drawn once at its old position and
  // then jumped — the preview "riding" back and forth while sweeping.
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
    // "Automatically refresh previews" off means show whatever thumbnail is
    // already cached (even if stale or missing) rather than issuing a fresh
    // native CapturePreview on every hover — the toggle exists specifically
    // so this cost can be turned off on a machine where it isn't free.
    //
    // Only once the pointer has settled: a capture stalls the window's thread,
    // and one per tab passed over made a fast sweep stutter.
    if (!settings.autoRefreshPreviews) return;
    const timer = window.setTimeout(() => requestFreshIfStale(tab.id), CAPTURE_DWELL_MS);
    return () => window.clearTimeout(timer);
  }, [previewOpen, tab.id, settings.autoRefreshPreviews]);

  // Clamp the floating preview to stay fully inside the window: measure its
  // actual rendered size (unknown ahead of time — it depends on content),
  // then correct left/top so it never spills past the viewport edges, and
  // flip to the opposite side when there isn't room on the preferred one.
  // Runs before paint (useLayoutEffect) so there's no visible jump.
  // Keyed by the render key, not the id: a tab created from the + button
  // starts as a placeholder and changes id when the real one arrives (see
  // lib/pendingTabs), and a preview opened in between was left registered
  // under the placeholder's id — a notch cut out of the page for good.
  const overlayId = `tabPreview-${tab.renderKey ?? tab.id}`;

  useLayoutEffect(() => {
    if (!rect || !previewOpen) return;
    const el = portalRef.current;
    if (!el) return;

    const width = el.offsetWidth || settings.previewWidth;
    const height = el.offsetHeight || 200;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // Must match Rust's layout_metrics (state/browser_state.rs) — vertical
    // mode has no titlebar row, so chrome_height is smaller there.
    const chromeHeight = chromeHeightFor(settings.tabLayout, {
      showBookmarksBar: settings.showBookmarksBar,
      compactUi: settings.compactUi,
    });

    let left: number;
    let top: number;

    if (previewDirection === "right") {
      // The gap is kept from the sidebar's edge, not from the tab inside it
      // (which sits a few pixels in), so it matches the other panels'.
      const sidebarRight = document.querySelector("[data-sidebar]")?.getBoundingClientRect().right ?? rect.right;
      left = sidebarRight + PREVIEW_GAP_PX;
      if (left + width > vw - VIEWPORT_MARGIN_PX) {
        left = rect.left - width - PREVIEW_GAP_PX;
      }
      top = Math.min(rect.top, vh - height - VIEWPORT_MARGIN_PX);
    } else {
      left = rect.left;
      // The tab anchor sits inside the titlebar row, well above the bottom
      // of the toolbar/bookmarks bar — never let the preview start higher
      // than that, or it covers the address bar and bookmarks chips instead
      // of sitting below them.
      top = Math.max(rect.bottom + PREVIEW_GAP_PX, chromeHeight + PREVIEW_GAP_PX);
      if (top + height > vh - VIEWPORT_MARGIN_PX) {
        top = rect.top - height - PREVIEW_GAP_PX;
      }
    }

    left = Math.min(Math.max(left, VIEWPORT_MARGIN_PX), vw - width - VIEWPORT_MARGIN_PX);
    top = Math.max(top, VIEWPORT_MARGIN_PX);

    setPlacement({ left, top });

    // Sweeping from one tab to the next: the new card appears at once instead
    // of replaying the fade-in on every tab, which read as lag and flicker.
    el.style.setProperty(
      "--preview-anim-ms",
      sweepOpenRef.current ? "0ms" : `${settings.previewAnimationSpeedMs}ms`,
    );

    // The preview sits below chrome_height, in the region the native content
    // webview normally covers — register its exact rect (see
    // lib/chromeOverlay.ts) so App.tsx can have Rust clip a matching notch
    // out of the webview instead of hiding or moving it.
    // The hole is a native region with hard, unsmoothed edges, while the card's
    // own border is smoothed. Cut to the card's exact outline, the hole shaved
    // the border's outer pixels off along the curves, so the corners looked
    // thinner than the sides. One pixel larger all round keeps the whole
    // border inside; the extra ring shows the card's own colour (App.tsx).
    const HOLE_GROW_PX = 1;
    setChromeOverlayOpen(overlayId, {
      extraTop: top + height + HOLE_GROW_PX - chromeHeight,
      // The notch starts at the preview itself, for the sidebar's and for the
      // strip's alike. The strip's used to be cut from the page's top edge,
      // which left the few pixels between the toolbar and the card open to
      // the chrome's own background: a green band across the top of every
      // preview. Now the page shows in that gap, as it does in other browsers.
      top: top - HOLE_GROW_PX,
      // The card's own corner radius, grown with the hole so the two stay
      // concentric.
      radius: (parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0) + HOLE_GROW_PX,
      left: left - HOLE_GROW_PX,
      right: left + width + HOLE_GROW_PX,
    });
    // Released by whichever comes first — the preview closing, any input
    // below changing, or the card unmounting — always under the same id it
    // was registered with, so no path can leave a notch behind.
    return () => {
      lastPreviewClosedAt = performance.now();
      setChromeOverlayOpen(overlayId, false);
    };
    // `showBookmarksBar` and `compactUi` are in here because the notch is cut
    // relative to `chromeHeight`, which is computed from both: toggling the
    // bookmarks bar while a preview is open moves the chrome's bottom edge,
    // and without recomputing, the hole in the webview stops lining up with
    // the preview sitting in it.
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

  // `mouseleave` alone cannot be trusted to close the preview: the page
  // under it is a separate native window, and a cursor that leaves the tab
  // straight onto the page sometimes never produces the event here — the
  // card stayed open, and the page stayed notched, until the tab was hovered
  // again. So while it is open, check where the cursor really is and close
  // it once that is on neither the tab nor the card.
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
    // Right-clicking the tab whose own menu is already open closes it
    // instead of re-showing it — the same button it opened with.
    if (contextMenuOpen) {
      void hideOverlay();
      return;
    }
    const groupId = groups.find((g) => g.tabIds.includes(tab.id))?.id ?? null;
    // Only a grouped tab shows "Remove from group" (no flyout, no extra
    // height); an ungrouped tab gets the "Add to group" flyout, which needs
    // room for every existing group's row plus the new-group creator.
    const groupRows = groupId === null ? Math.min(groups.length, 5) * GROUP_ROW_HEIGHT + NEW_GROUP_BLOCK_HEIGHT : 0;
    // Count items actually shown: 9 fixed + 2 conditional.
    // Fixed: Pin, Duplicate, Incognito, Group, Reload automatically, Mute,
    // NeverSuspend, CloseOthers, Close.
    // Conditional: Bookmark (if URL is bookmarkable), SuspendNow (if !isActive && !suspended).
    // The same rule the menu itself applies (TabContextMenuPanel).
    const canBookmark = !isInternalPageUrl(tab.url);
    const suspendable = !isActive && !suspended;
    const itemCount = 9 + (canBookmark ? 1 : 0) + (suspendable ? 1 : 0);
    const contextMenuHeight = itemCount * CONTEXT_MENU_ITEM_HEIGHT + CONTEXT_MENU_PADDING;
    const menuHeight = contextMenuHeight + groupRows;
    void showOverlay(
      "tab-context",
      {
        // Kept inside the window. The overlay is a child of it and is cut off
        // at its edges, so a menu opened from a tab near the bottom of the
        // vertical list (or the right end of the strip) lost its last items —
        // "Close tab" among them.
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
      },
    );
  }

  /** Keyboard equivalents for everything the row supports by mouse.
   * Arrow keys move focus between tabs (the standard `tablist` pattern,
   * handled by the strip so focus order follows the rendered order rather
   * than this component's knowledge of its siblings). */
  function handleKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    switch (e.key) {
      case "Enter":
      case " ":
        e.preventDefault();
        onSelect();
        break;
      // Delete matches the tablist authoring practice for a removable tab;
      // Ctrl+W is handled globally and works here too.
      case "Delete":
        e.preventDefault();
        onClose();
        break;
      case "ArrowLeft":
      case "ArrowRight":
      case "Home":
      case "End": {
        const strip = e.currentTarget.closest("[role='tablist']");
        if (!strip) return;
        const rows = Array.from(strip.querySelectorAll<HTMLElement>("[role='tab']"));
        const current = rows.indexOf(e.currentTarget);
        if (current === -1) return;
        e.preventDefault();
        const next =
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? rows.length - 1
              : (current + (e.key === "ArrowRight" ? 1 : -1) + rows.length) % rows.length;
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
      {/* A real `role="tab"` with a roving tabindex, not a bare clickable
          div. The tab strip was previously unreachable by keyboard
          entirely: no element in it could take focus, so switching tabs
          without a mouse was impossible and screen readers announced
          nothing meaningful. `aria-selected` carries the active state that
          was only expressed as a CSS class before. */}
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
        // Middle-click closes the tab (`Settings::middle_click_closes_tab`)
        // — `onAuxClick` rather than `onMouseDown` so a middle-press that
        // ends elsewhere doesn't close anything, and `preventDefault` stops
        // the browser's own middle-click autoscroll from kicking in.
        onAuxClick={(e) => {
          if (e.button !== 1 || !settings.middleClickClosesTab) return;
          e.preventDefault();
          e.stopPropagation();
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
          // Not at once: a neighbour's card is about to take this one's place,
          // and closing first left a gap that read as the preview breaking.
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
        {loading ? (
          <Loader2 size={14} className={styles.spinner} />
        ) : tab.incognito ? null : (
          // An incognito tab shows the mask and nothing else: no site icon
          // (it is never fetched, see Favicon) and so no placeholder globe in
          // its place either.
          <span className={suspended ? styles.suspendedFavicon : undefined}>
            <Favicon url={tab.url} incognito={tab.incognito} iconUrl={tabFavicons.get(tab.id)} />
          </span>
        )}
        {suspended && (
          <MoonStar size={11} strokeWidth={2.25} className={styles.suspendedBadge} />
        )}
        {tab.incognito && (
          <VenetianMask size={12} strokeWidth={2.25} className={styles.incognitoBadge} />
        )}
        {/* `showAudioStatus` was stored and toggleable in Settings but read
            nowhere, so the switch did nothing — the badge always showed. A
            muted tab keeps its badge either way: that one is the only
            affordance for unmuting it, and hiding it would strand the tab
            silent with no way back. */}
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
        {/* Pinned tabs collapse to icon-only (see .tabPinned in
            TabBar.module.css, which fixes the row's width at 40px) — the
            expand handle and close button above/below both have their own
            fixed widths that, combined with the favicon, don't fit that
            width at all, let alone alongside a title. Matches Chrome/
            Firefox, where a pinned tab has no visible close button either
            (closed via the context menu or a middle click instead). */}
        {/* `Settings::tab_close_button`: "hover" is the original behaviour
            (the CSS reveals it on hover/active), "always" pins it visible.
            A pinned tab never had one either way. */}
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
