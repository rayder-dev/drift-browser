import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "./lib/events";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { WindowControls } from "./components/WindowControls/WindowControls";
import { Toolbar } from "./components/Toolbar/Toolbar";
import { AddressBarHandle } from "./components/AddressBar/AddressBar";
import { BookmarksBar } from "./components/BookmarksBar/BookmarksBar";
import { SplitPanePicker } from "./components/SplitView/SplitPanePicker";
import { SplitDivider } from "./components/SplitView/SplitDivider";
import { SplitPaneHeader } from "./components/SplitView/SplitPaneHeader";
import { useNavigation } from "./hooks/useNavigation";
import { useAdblockStats } from "./hooks/useAdblockStats";
import { useZoom } from "./hooks/useZoom";
import { useGlobalShortcuts } from "./hooks/useGlobalShortcuts";
import { useResetOnChange } from "./hooks/useResetOnChange";
import { useOverlayOpen } from "./lib/overlayState";
import {
  hideOverlay,
  setContentOverlay,
  setWebviewVisible,
  runBookmarklet,
  showOverlay,
  showPrintUI,
  printToPdf,
  openReadingMode,
  closeReadingMode,
  ReadingModeContent,
  suspendTab,
  captureScreenshot,
  captureFullPageScreenshot,
  stashScreenshot,
  SCREENSHOT_URL,
  setInsightPanelOpen,
  respondToPermission,
  PermissionKind,
  openSiteAsApp,
  createSiteAppShortcut,
  signalChromeReady,
  WorkspaceTab,
  WorkspaceGroupData,
  reloadPage,
  answerPageDialog,
  hardReload,
  savePageAs,
  openNewWindow,
  navigateTo,
  stopPage,
  HISTORY_URL,
  DOWNLOADS_URL,
  BOOKMARKS_URL,
  NEW_TAB_URL,
  getSettings,
  isInternalPageUrl,
  type Settings,
} from "./lib/tauriApi";
import { isPendingTabId } from "./lib/pendingTabs";
import { InsightPanel, type InsightRequest } from "./components/Insight/InsightPanel";
import { SessionRestorePrompt } from "./components/SessionRestore/SessionRestorePrompt";
import { UnresponsivePrompt } from "./components/SessionRestore/UnresponsivePrompt";
import { PageDialogPrompt, type PageDialog } from "./components/SessionRestore/PageDialogPrompt";
import { HabitSuggestionPrompt } from "./components/SessionRestore/HabitSuggestionPrompt";
import { ReadingPanel } from "./components/ReadingPanel/ReadingPanel";
import { CommandPalette } from "./components/CommandPalette/CommandPalette";
import { openSidePanel } from "./lib/sidePanel";
import { activeSearchEngineId, buildSearchUrl } from "./lib/searchEngine";
import { useChromeDrop } from "./hooks/useChromeDrop";
import { TaskManager } from "./components/TaskManager/TaskManager";
import { resolveInputToUrl } from "./lib/urlInput";
import { useChromeOverlayRect } from "./lib/chromeOverlay";
import { reportFailure, showNotice } from "./lib/notice";
import { stitchFullPageCapture } from "./lib/screenshotStitch";
import { READING_PANEL_WIDTH_PX, chromeHeightFor } from "./lib/chromeMetrics";
import { useInsightDock } from "./lib/insightDock";
import { setContentInsets } from "./lib/contentInsets";
import { VerticalTabList } from "./components/TabBar/VerticalTabList";
import { HoverBookmarksBar } from "./components/BookmarksBar/HoverBookmarksBar";
import { PANE_HEADER_FRAC } from "./lib/splitView";
import { TabSystemProvider } from "./state/TabSystemContext";
import { LockGate } from "./lock/LockGate";
import { useTabSystem } from "./state/useTabSystem";
import { t } from "./i18n";

/** Tracks the window's own size so split-view panes can be pixel-positioned
 * in chrome to exactly match the fractional rects Rust applies to the
 * native webviews (see lib/splitView.ts). */
function useWindowSize() {
  const [size, setSize] = useState({ width: window.innerWidth, height: window.innerHeight });
  useEffect(() => {
    function handleResize() {
      setSize({ width: window.innerWidth, height: window.innerHeight });
    }
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);
  return size;
}

/** Mirrors the `permission-requested` payload emitted by
 * `permissions::native::install`. */
interface PermissionRequest {
  requestId: string;
  origin: string;
  kind: PermissionKind;
}

// The actual page content is rendered by native child webviews that Rust
// positions below this chrome, one per tab (see
// src-tauri/src/commands/tabs.rs). This component only owns the titlebar
// (with the horizontal tab strip inside it), toolbar, and bookmarks bar; the
// content area below them is left transparent so the native webview shows
// through. There is no vertical sidebar/icon-rail — horizontal tabs are the
// only layout mode.
function AppShell() {
  const {
    tabs,
    activeTabId,
    togglePinned,
    closeTab,
    openNewTab,
    selectTab,
    draggedSource,
    setDraggedSource,
    splitView,
    loadingTabIds,
    reopenLastClosedTab,
    createGroup,
    addTabToGroup,
    removeTabFromGroup,
    settings,
    toggleSuspensionDisabled,
    toggleMuted,
    duplicateTab,
    getRecentTabIds,
    pendingSession,
    pendingHabitSites,
    closingTabCount,
    answerClosePrompt,
    pinnedTabIds,
  } = useTabSystem();
  const activeTab = tabs.find((t) => t.id === activeTabId);
  // Pulled out as primitives so the effects that need them (the overflow
  // menu's "Open as app", below) can depend on the two values rather than on
  // an object whose identity changes with every render.
  const activeUrl = activeTab?.url;
  const activeTitle = activeTab?.title;
  // A fresh tab starts with the cursor in the address bar, as in every
  // browser. The page's own search box used to grab focus (autoFocus), which
  // sent whatever the person typed there instead of to the address bar.
  // The global "Block ads and trackers" switch only reaches a page on its
  // next load, so flipping it left every open site as it was. The switch is
  // thrown from the Settings tab, which is itself the active one, so it is
  // the open websites that get reloaded, not the active tab. Past the cache
  // (Ctrl+F5): a cached copy still holds the ads that were let in, or the
  // pieces that blocking had cut out.
  const tabsForAdblockRef = useRef(tabs);
  tabsForAdblockRef.current = tabs;
  useEffect(() => {
    let last: boolean | undefined;
    void getSettings()
      .then((s) => {
        last ??= s.adblockEnabled;
      })
      .catch(() => {});
    const unlisten = listen<Settings>("settings-changed", (event) => {
      const next = event.payload.adblockEnabled;
      const before = last;
      last = next;
      if (before === undefined || before === next) return;
      for (const tab of tabsForAdblockRef.current) {
        if (isPendingTabId(tab.id) || !tab.url || isInternalPageUrl(tab.url)) continue;
        void hardReload(tab.id).catch(() => {});
      }
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);
  const blankActiveTabId = activeUrl === NEW_TAB_URL ? activeTabId : undefined;
  useEffect(() => {
    if (!blankActiveTabId) return;
    // The keyboard focus of the window is not ours when a tab is opened: it
    // stays in the page of the tab that was in front, which is then hidden,
    // and what is typed goes to a window nobody can see. Telling the page
    // inside this document to focus the address does nothing for that, and
    // asking once is too early or too late depending on how long the swap of
    // pages takes. So it is asked again every 100ms until this window has held
    // the focus for half a second, for 2.5 seconds at most. It gives way as
    // soon as something has been typed: focusing selects the address, and
    // selecting over a letter just typed would eat it.
    let held = 0;
    let ticks = 0;
    const tick = () => {
      const active = document.activeElement;
      if (active instanceof HTMLInputElement && active.value !== "") return stop();
      if (document.hasFocus()) {
        if (++held >= 5) return stop();
      } else {
        held = 0;
        void getCurrentWebview().setFocus().catch(() => {});
      }
      if (!(active instanceof HTMLInputElement)) addressBarRef.current?.focus();
      if (++ticks >= 25) stop();
    };
    const interval = window.setInterval(tick, 100);
    function stop() {
      window.clearInterval(interval);
    }
    const frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      stop();
    };
  }, [blankActiveTabId]);
  const { addressInput, setAddressInput, endAddressEdit, navigate, goHome: goHomeNav, goBack, goForward, reload, stop } =
    useNavigation(
      activeTabId,
      activeTab?.url,
      activeSearchEngineId(settings, Boolean(activeTab?.incognito)),
      settings.customSearchUrl,
      settings.customEngines,
    );
  const goHome = useCallback(() => goHomeNav(settings.homepage), [goHomeNav, settings.homepage]);

  // A bookmarklet runs *in* the page the person is looking at, so unlike an
  // ordinary bookmark it needs the active tab rather than a URL. The code
  // itself never travels from here — Rust reads it out of the bookmark
  // store, see `run_bookmarklet`.
  const runBookmarkletHere = useCallback(
    (bookmarkId: string) => {
      if (!activeTabId) return;
      void runBookmarklet(activeTabId, bookmarkId);
    },
    [activeTabId],
  );
  const isActiveTabLoading = activeTabId ? loadingTabIds.has(activeTabId) : false;
  const { zoom, zoomIn, zoomOut, resetZoom } = useZoom(activeTabId);
  const blockedCount = useAdblockStats(activeTabId);
  // The shortcuts list is a side panel in the overlay, like the stash list;
  // "open" here only means it is up, so a click on the chrome can close it.
  const shortcutsOpen = useOverlayOpen("shortcuts");
  const openShortcuts = useCallback(() => void openSidePanel("shortcuts", settings), [settings]);
  const [insightOpen, setInsightOpen] = useState(false);
  // Dialogs pages asked for (alert, confirm, sign-in…), answered one at a
  // time — see PageDialogPrompt.
  const [pageDialogs, setPageDialogs] = useState<PageDialog[]>([]);
  useEffect(() => {
    const unlisten = listen<PageDialog>("page-dialog", (e) => setPageDialogs((queue) => [...queue, e.payload]));
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);
  const firstDialogTab = pageDialogs[0]?.tabId;
  useEffect(() => {
    if (firstDialogTab && firstDialogTab !== activeTabId && tabs.some((tab) => tab.id === firstDialogTab)) {
      void selectTab(firstDialogTab);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstDialogTab]);
  // The page context menu's own items (see context_menu.rs): a link in a
  // new tab, window or incognito window, and selected text searched for
  // with the person's search engine. Read through a ref so the listeners
  // are not re-made on every render.
  const contextActions = useRef({ openNewTab, searchFor: (text: string) => text });
  useEffect(() => {
    contextActions.current = {
      openNewTab,
      searchFor: (text: string) =>
        buildSearchUrl(
          text,
          activeSearchEngineId(settings, Boolean(activeTab?.incognito)),
          settings.customSearchUrl,
          settings.customEngines,
        ),
    };
  });
  useEffect(() => {
    const openLink = listen<{ url: string; mode: "tab" | "window" | "incognito" }>("context-open-link", (e) => {
      const { url, mode } = e.payload;
      if (mode === "tab") void contextActions.current.openNewTab(url, false, true, true);
      else void openNewWindow(mode === "incognito", url).catch(reportFailure);
    });
    const search = listen<{ text: string }>("context-search", (e) => {
      void contextActions.current.openNewTab(contextActions.current.searchFor(e.payload.text), false, false, true);
    });
    return () => {
      openLink.then((fn) => fn());
      search.then((fn) => fn());
    };
  }, []);
  // A link, text or file dropped onto a tab, the tab strip or the address
  // bar (see useChromeDrop).
  useChromeDrop(
    (target, [first, ...rest]) => {
      if (target.kind === "tab") {
        void navigateTo(target.tabId, first);
        void selectTab(target.tabId);
      } else if (target.kind === "address" && activeTabId) {
        void navigateTo(activeTabId, first);
      } else {
        void openNewTab(first);
      }
      for (const url of rest) void openNewTab(url, undefined, true);
    },
    (text) =>
      resolveInputToUrl(
        text,
        activeSearchEngineId(settings, Boolean(activeTab?.incognito)),
        settings.customSearchUrl,
        settings.customEngines,
      ),
  );
  // Shift+Esc — see TaskManager.
  const [taskManagerOpen, setTaskManagerOpen] = useState(false);
  // A tab whose page the engine reports as hung — see UnresponsivePrompt.
  const [hungTabId, setHungTabId] = useState<string | null>(null);
  useEffect(() => {
    const unlisten = listen<{ id: string }>("tab-unresponsive", (e) => setHungTabId(e.payload.id));
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);
  // What the tools were last asked to do when opened from outside: the
  // Console, the element picker, or the element under a right-click.
  const [insightRequest, setInsightRequest] = useState<InsightRequest | null>(null);
  const askInsight = useCallback((kind: InsightRequest["kind"], x?: number, y?: number) => {
    setInsightOpen(true);
    setInsightRequest((prev) => ({ seq: (prev?.seq ?? 0) + 1, kind, x, y }));
  }, []);
  // Which edge Insight is docked to and how big it is — moved and resized
  // from the panel itself, as in Chrome's DevTools.
  const { dock: insightDock, moveTo: moveInsight, resize: resizeInsight } = useInsightDock();
  const [paletteOpen, setPaletteOpen] = useState(false);
  // Ctrl+Shift+A opens the same palette showing only the open tabs.
  const [paletteTabsOnly, setPaletteTabsOnly] = useState(false);
  // A page (video or otherwise) has entered fullscreen and owns the whole
  // window — see fullscreen.rs, which emits this and simultaneously collapses
  // the chrome insets to zero so the content webview covers everything.
  // Chrome is unmounted rather than just covered: relying on the content
  // webview to occlude it meant any gap in its geometry (notably during the
  // asynchronous fullscreen transition) exposed the toolbar over the video.
  const [pageFullscreen, setPageFullscreen] = useState(false);
  useEffect(() => {
    // The reminder that what fills the window is a page (see
    // FullscreenHintPanel). Shown once the window has settled, since entering
    // full screen closes any overlay and raises the page above it.
    let hintTimer: number | undefined;
    let hintShown = false;
    const unlisten = listen<{ id: string; fullscreen: boolean }>("tab-fullscreen", (event) => {
      setPageFullscreen(event.payload.fullscreen);
      window.clearTimeout(hintTimer);
      if (event.payload.fullscreen) {
        hintTimer = window.setTimeout(() => {
          hintShown = true;
          const width = Math.min(400, Math.max(window.innerWidth - 32, 200));
          void showOverlay("fullscreen-hint", {
            left: Math.max((window.innerWidth - width) / 2, 8),
            top: 24,
            width,
            height: 56,
          }).catch(() => {});
        }, 450);
      } else if (hintShown) {
        hintShown = false;
        void hideOverlay();
      }
    });
    return () => {
      window.clearTimeout(hintTimer);
      unlisten.then((fn) => fn());
    };
  }, []);

  // Back/Forward availability per tab, reported by WebView2's HistoryChanged
  // (see `install_spa_navigation_tracking` in commands/tabs.rs). A tab not
  // heard from yet — suspended, or still loading its first page — counts as
  // able to go either way, so the buttons are never wrongly dead.
  const [navState, setNavState] = useState<Record<string, { back: boolean; forward: boolean }>>({});
  useEffect(() => {
    const unlisten = listen<{ id: string; back: boolean; forward: boolean }>("tab-nav-state", (event) => {
      const { id, back, forward } = event.payload;
      setNavState((prev) => {
        const known = prev[id];
        if (known && known.back === back && known.forward === forward) return prev;
        return { ...prev, [id]: { back, forward } };
      });
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);
  const activeNav = activeTabId ? navState[activeTabId] : undefined;

  const [readingOpen, setReadingOpen] = useState(false);
  const [readingLoading, setReadingLoading] = useState(false);
  const [readingContent, setReadingContent] = useState<ReadingModeContent | null>(null);
  const [readingFontScale, setReadingFontScale] = useState(1);
  // Any of these are full-window portal modals (ShortcutsPanel-style)
  // that sit above the transparent chrome, so the active tab's native
  // content webview(s) need hiding the same way for all of them — see the
  // effect below.
  // The startup session prompt counts too: it's a portal modal over the
  // transparent chrome, so without hiding the native content webview it
  // would be painted over by the New Tab page beneath it.
  // Insight is deliberately *not* here: unlike these, it's a docked side
  // panel (see insightPanelInset below, same shape as reading mode) rather
  // than a floating modal — a devtools panel that hides the page it's
  // inspecting defeats the point of having it open.
  // `closingTabCount` belongs here for the same reason `pendingSession`
  // does: it is a portal modal over transparent chrome, and without hiding
  // the tab's native webview the dialog would be painted over by the page
  // it is asking about.
  // So does the habit suggestion ("Open your usual tabs?"), which was left
  // out: it sat centred over the page area, under the page's own webview,
  // and all that showed of it was the dimmed toolbar.
  const anyModalOpen =
    paletteOpen ||
    pendingSession !== null ||
    pendingHabitSites !== null ||
    hungTabId !== null ||
    taskManagerOpen ||
    pageDialogs.length > 0;
  const overlayRect = useChromeOverlayRect();
  const NO_OVERLAY = { extraTop: 0, top: 0, left: 0, right: 0, radius: 0 };
  const { layout, paneTabIds, paneRects, dividers, splits, setLayout, assignPane, unassignPane, setSplitValue } =
    splitView;
  const windowSize = useWindowSize();
  // Must match layout_metrics's sidebar_inset in
  // src-tauri/src/state/browser_state.rs, which Rust uses to inset the
  // actual content webview — split-view's pane rects (below) are computed
  // against this same reduced width so the chrome-drawn dividers/pickers
  // line up with where the webviews really are. (Combining vertical tabs
  // with a multi-pane split layout isn't fully exercised beyond this;
  // the common single-pane case is exact.)
  // All three insets collapse to zero in page fullscreen, mirroring
  // `current_metrics` in src-tauri/src/commands/tabs.rs — the two sides have
  // to agree on the content rect, and there the tab gets the whole window.
  const sidebarInset =
    pageFullscreen || settings.tabLayout !== "vertical" ? 0 : settings.sidebarWidth;
  // Must match Rust's READING_PANEL_WIDTH (state/browser_state.rs), which
  // content_size() subtracts from the content webview's width as a *right*
  // inset whenever the reading panel is open — see the effects below that
  // call openReadingMode/closeReadingMode to keep Rust's own flag in sync.
  const readingPanelInset = readingOpen && !pageFullscreen ? READING_PANEL_WIDTH_PX : 0;
  // The Insight panel takes its size off whichever edge it is docked to.
  // Rust's `content_size`/`current_metrics` take the same off the content
  // webview, kept in step by the effect below that reports the dock.
  const insightShown = insightOpen && !pageFullscreen;
  const insightPanelInset = insightShown && insightDock.side === "right" ? insightDock.size : 0;
  const insightLeftInset = insightShown && insightDock.side === "left" ? insightDock.size : 0;
  const insightBottomInset = insightShown && insightDock.side === "bottom" ? insightDock.size : 0;
  const contentWidth = Math.max(
    windowSize.width - sidebarInset - insightLeftInset - readingPanelInset - insightPanelInset,
    0,
  );
  // Published so `useSplitView` — which runs in TabSystemContext, above this
  // component, and so cannot be handed these as props — measures its content
  // box against the same width Rust does. See lib/contentInsets.ts.
  useEffect(() => {
    setContentInsets({
      right: readingPanelInset + insightPanelInset,
      left: insightLeftInset,
      bottom: insightBottomInset,
    });
  }, [readingPanelInset, insightPanelInset, insightLeftInset, insightBottomInset]);
  // Must match Rust's layout_metrics (state/browser_state.rs) — vertical
  // mode has no titlebar row, so chrome_height is smaller there.
  const chromeHeight = pageFullscreen ? 0 : chromeHeightFor(settings.tabLayout, {
        showBookmarksBar: settings.showBookmarksBar,
        compactUi: settings.compactUi,
      });
  const contentHeight = Math.max(windowSize.height - chromeHeight - insightBottomInset, 0);
  const [hoveredPaneIndex, setHoveredPaneIndex] = useState<number | null>(null);

  // Belt-and-suspenders against the panel getting stuck on "Extracting
  // article…" forever: `reading-mode-content` only arrives if the page's
  // extraction script both runs and successfully calls back (see
  // reader_mode.rs's own try/catch for the "runs but throws" case), but nothing
  // guarantees the `eval` even reaches a live page at all — the tab can
  // navigate away mid-extraction, or `openReadingMode` itself can reject
  // (dead webview, closed tab). Either way this timer clears the loading
  // state on its own after a few seconds so the panel falls through to its
  // "couldn't find readable content" message instead of spinning forever.
  const readingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The tab the panel last asked for its article. An answer from any other
  // is stale — a quick switch from A to B let A's late reply replace B's
  // article — and is dropped (see the `reading-mode-content` listener).
  const readingTabRef = useRef<string | null>(null);
  const startReadingExtraction = useCallback((tabId: string) => {
    readingTabRef.current = tabId;
    setReadingLoading(true);
    setReadingContent(null);
    if (readingTimeoutRef.current) clearTimeout(readingTimeoutRef.current);
    readingTimeoutRef.current = setTimeout(() => setReadingLoading(false), 6000);
    void openReadingMode(tabId).catch(() => setReadingLoading(false));
  }, []);

  // Opening/closing is driven from here (not an effect keyed on readingOpen)
  // so it fires exactly once per click/shortcut. Re-extraction when the
  // active tab changes *while* the panel is already open is handled by the
  // effect below instead, keyed on activeTabId — toggling readingOpen here
  // doesn't touch activeTabId, so the two never double-fire each other.
  const toggleReading = useCallback(() => {
    if (readingOpen) {
      setReadingOpen(false);
      setReadingContent(null);
      readingTabRef.current = null;
      if (readingTimeoutRef.current) clearTimeout(readingTimeoutRef.current);
      void closeReadingMode();
    } else if (activeTabId) {
      setReadingOpen(true);
      startReadingExtraction(activeTabId);
    }
  }, [readingOpen, activeTabId, startReadingExtraction]);

  // Re-extracts for whichever tab is active whenever it changes while the
  // panel is open, so switching tabs updates the panel the way Chrome's own
  // reading mode follows the active tab instead of freezing on the page it
  // was opened from.
  useEffect(() => {
    if (!readingOpen || !activeTabId) return;
    // An errand, not a state sync: the panel asks the newly active tab for its
    // article, and that request flips a loading flag on its way out — which is
    // what the rule sees. Doing it at the callers instead would mean every
    // place that switches a tab (the bar, the palette, the shortcuts, the
    // context menu) having to know about reading mode.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    startReadingExtraction(activeTabId);
    // Keyed on the tab alone: opening the panel is handled by `toggleReading`
    // above, and adding `readingOpen` here would extract twice for one click.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTabId]);

  // And again whenever the tab finishes loading another page while the panel
  // is open: following a link kept the panel on the article it was opened
  // from. On the load's end rather than its start, so the extraction reads
  // the new page and not the one being left or a half-loaded one.
  // A switch to another tab is the effect above's to answer, so this only
  // counts a load that ended in the tab it started in.
  const wasLoadingRef = useRef({ tabId: activeTabId, loading: isActiveTabLoading });
  useEffect(() => {
    const previous = wasLoadingRef.current;
    wasLoadingRef.current = { tabId: activeTabId, loading: isActiveTabLoading };
    const finished = previous.tabId === activeTabId && previous.loading && !isActiveTabLoading;
    if (!finished || !readingOpen || !activeTabId) return;
    startReadingExtraction(activeTabId);
    // Keyed on the tab and its loading flag, for the same reason as above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTabId, isActiveTabLoading]);

  useEffect(() => {
    const unlisten = listen<ReadingModeContent>("reading-mode-content", (event) => {
      if (event.payload.tabId !== readingTabRef.current) return;
      if (readingTimeoutRef.current) clearTimeout(readingTimeoutRef.current);
      setReadingLoading(false);
      setReadingContent(event.payload);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  // Keeps Rust's record of the dock (which drives the content webview's
  // inset — see `insightPanelInset` above) in step with this toggle and
  // with the panel being moved. Resizing is Rust's own doing (it follows the
  // pointer, see `insight_start_resize`) and only reported back here.
  useEffect(() => {
    void setInsightPanelOpen(insightOpen, insightDock.side, insightDock.size);
    // The size is deliberately not a dependency: while it is being dragged
    // Rust already has every value, and sending each back would only race
    // the drag.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [insightOpen, insightDock.side]);
  useEffect(() => {
    const resized = listen<number>("insight-dock-resized", (e) => resizeInsight(e.payload, false));
    const ended = listen<number>("insight-dock-resize-end", (e) => resizeInsight(e.payload, true));
    return () => {
      void resized.then((fn) => fn());
      void ended.then((fn) => fn());
    };
  }, [resizeInsight]);

  // Ctrl+L / Ctrl+D reach into the address bar, whose focus and bookmark
  // state aren't lifted into App — see `AddressBarHandle`.
  const addressBarRef = useRef<AddressBarHandle | null>(null);

  // A run of Ctrl+Tab presses in most-recently-used order walks one snapshot
  // of that order. Each switch moves the tab it lands on to the front of the
  // live list, so reading the live list on every press only ever bounced
  // between the two most recent tabs and never reached a third. Browsers
  // keep walking until Ctrl is let go; the release of a key held over a page
  // never reaches this document, so a pause between presses stands in for it.
  const mruWalkRef = useRef<{ order: string[]; at: number; time: number } | null>(null);
  const MRU_WALK_PAUSE_MS = 1000;

  /** Moves `delta` places through the tab strip, wrapping at both ends the
   * way Ctrl+Tab does in every browser. */
  const cycleTab = useCallback(
    async (delta: number) => {
      if (tabs.length < 2) return;
      // `Settings::ctrl_tab_recent_order` — walk the most-recently-used
      // order instead of the strip, so Ctrl+Tab returns to the tab you were
      // just on rather than whichever one happens to sit next to it. Closed
      // tabs are filtered out: the recency list is append-only.
      if (settings.ctrlTabRecentOrder) {
        const open = new Set(tabs.map((t) => t.id));
        const now = Date.now();
        let walk = mruWalkRef.current;
        const stale =
          !walk ||
          now - walk.time > MRU_WALK_PAUSE_MS ||
          walk.order[walk.at] !== activeTabId ||
          walk.order.some((id) => !open.has(id));
        if (stale) {
          const order = getRecentTabIds().filter((id) => open.has(id));
          walk = { order, at: Math.max(order.indexOf(activeTabId ?? ""), 0), time: now };
        }
        if (walk && walk.order.length >= 2) {
          const at = (walk.at + delta + walk.order.length) % walk.order.length;
          mruWalkRef.current = { order: walk.order, at, time: now };
          await selectTab(walk.order[at]);
          return;
        }
      }
      const current = tabs.findIndex((t) => t.id === activeTabId);
      if (current === -1) return;
      const next = (current + delta + tabs.length) % tabs.length;
      await selectTab(tabs[next].id);
    },
    [tabs, activeTabId, selectTab, settings.ctrlTabRecentOrder, getRecentTabIds],
  );

  const FIND_BAR_WIDTH = 320;
  const FIND_BAR_HEIGHT = 36;
  const FIND_KIND = "find";

  // Ctrl+F's bar is aimed at one particular tab — its payload carries that
  // tab's id, and every keystroke in it searches *that* tab. It is also a
  // separate always-on-top window that nothing takes down on a tab switch,
  // so it used to stay on screen over the new tab while still driving the
  // one the user had just left. It closes with the tab it belongs to; the
  // panel clears that tab's highlights as it goes (see FindBarPanel).
  const findOpen = useOverlayOpen(FIND_KIND);
  const findTabRef = useRef<string | null>(activeTabId);
  useEffect(() => {
    const previous = findTabRef.current;
    findTabRef.current = activeTabId;
    if (findOpen && previous !== activeTabId) void hideOverlay();
  }, [activeTabId, findOpen]);
  useGlobalShortcuts({
    onZoomIn: zoomIn,
    onZoomOut: zoomOut,
    onZoomReset: resetZoom,
    onFind: () => {
      if (!activeTabId) return;
      void showOverlay(
        FIND_KIND,
        {
          // Over the page, not over the reading or Insight panel docked to
          // its right.
          left: windowSize.width - readingPanelInset - insightPanelInset - FIND_BAR_WIDTH - 16,
          top: chromeHeight + 8,
          width: FIND_BAR_WIDTH,
          height: FIND_BAR_HEIGHT,
        },
        { tabId: activeTabId },
      );
    },
    onPrint: () => {
      if (activeTabId) void showPrintUI(activeTabId);
    },
    onReopenClosedTab: () => void reopenLastClosedTab(),
    onToggleSplit: () => setLayout(layout === "1x1" ? "2col" : "1x1"),
    onCommandPalette: () => {
      setPaletteTabsOnly(false);
      setPaletteOpen((v) => !v);
    },
    onTabSearch: () => {
      // Pressed again while it is up, it closes; pressed over the full
      // palette, it switches to the tabs rather than closing.
      if (paletteOpen && paletteTabsOnly) {
        setPaletteOpen(false);
        return;
      }
      setPaletteTabsOnly(true);
      setPaletteOpen(true);
    },
    onToggleReader: toggleReading,
    onToggleInsight: () => setInsightOpen((v) => !v),
    onInsightConsole: () => askInsight("console"),
    onInsightInspect: () => askInsight("inspect"),
    onReload: reload,
    onHardReload: () => {
      if (activeTabId) void hardReload(activeTabId);
    },
    onNewWindow: () => void openNewWindow(false).catch(reportFailure),
    onNewIncognitoWindow: () => void openNewWindow(true).catch(reportFailure),
    // Not from a private tab: these pages show the ordinary session's
    // history and bookmarks.
    onHistory: () => {
      if (!activeTab?.incognito) void openNewTab(HISTORY_URL);
    },
    onDownloads: () => void openNewTab(DOWNLOADS_URL),
    onBookmarksManager: () => {
      if (!activeTab?.incognito) void openNewTab(BOOKMARKS_URL);
    },
    onTaskManager: () => setTaskManagerOpen((open) => !open),
    onSavePage: () => {
      if (activeTabId) void savePageAs(activeTabId);
    },
    onStopLoading: () => {
      if (activeTabId && isActiveTabLoading) void stopPage(activeTabId);
    },
    onBack: goBack,
    onForward: goForward,
    onNewTab: () => void openNewTab(),
    onCloseTab: () => {
      if (activeTabId) void closeTab(activeTabId);
    },
    onNextTab: () => void cycleTab(1),
    onPrevTab: () => void cycleTab(-1),
    onSelectTab: (position) => {
      // Ctrl+9 is "last tab" in every major browser, not "the ninth tab".
      const index = position === "last" ? tabs.length - 1 : position - 1;
      const target = tabs[index];
      if (target) void selectTab(target.id);
    },
    onFocusAddressBar: () => addressBarRef.current?.focus(),
    onBookmarkPage: () => addressBarRef.current?.toggleBookmark(),
  }, settings.customShortcuts);

  // The overflow menu's "Print..."/"Save as PDF" items live in the overlay
  // webview (see OverflowMenuPanel.tsx), so — same reason as "open-shortcuts"
  // above — they emit these events instead of calling showPrintUI/printToPdf
  // directly, since only this chrome document knows the active tab id.
  useEffect(() => {
    const unlistenPrint = listen("print-page", () => {
      if (activeTabId) void showPrintUI(activeTabId);
    });
    const unlistenSavePdf = listen("save-as-pdf", () => {
      if (activeTabId) void printToPdf(activeTabId);
    });
    const unlistenReopenClosed = listen("reopen-closed-tab", () => {
      void reopenLastClosedTab();
    });
    // Same cross-webview reason as print-page/save-as-pdf above — the
    // overflow menu's "Take screenshot" item lives in the overlay webview.
    // Captures first, then opens the editor tab only once the capture has
    // actually landed in PendingScreenshot (src-tauri/src/commands/screenshot.rs)
    // — opening the tab first would race the editor's own mount-time fetch
    // against the capture still being in flight.
    const unlistenScreenshot = listen("take-screenshot", () => {
      if (!activeTabId) return;
      // `forceNew`: an editor already open would otherwise be switched to,
      // and it only picks up a capture when it first loads — the second
      // screenshot showed the first one again.
      void captureScreenshot(activeTabId)
        .then(() => openNewTab(SCREENSHOT_URL, false, false, true))
        .catch(() => {});
    });
    // Same shape as "take-screenshot" above, but scrolls the page and
    // stitches the tiles into one image first (see lib/screenshotStitch.ts)
    // before stashing it under the same PendingScreenshot slot the editor
    // tab already knows how to read — the editor itself needs no changes to
    // support this, it never sees a difference between the two sources.
    const unlistenFullPageScreenshot = listen("take-full-page-screenshot", () => {
      if (!activeTabId) return;
      void captureFullPageScreenshot(activeTabId)
        .then((capture) => stitchFullPageCapture(capture))
        .then((dataUrl) => stashScreenshot(dataUrl))
        .then(() => openNewTab(SCREENSHOT_URL, false, false, true))
        .catch(() => {});
    });
    // "Open as app" / "Add desktop shortcut": the menu knows neither the
    // active tab's URL nor its title, so it asks for the action and this
    // document supplies both — same shape as print-page above.
    // Reported rather than swallowed: there is no toast in this chrome, but
    // a console error is the difference between "the backend refused" and
    // "the click never arrived" — which is exactly the pair that cannot be
    // told apart from a screenshot.
    const unlistenOpenAsApp = listen("open-as-app", () => {
      if (!activeUrl) {
        console.error("open as app: no active tab URL");
        return;
      }
      void openSiteAsApp(activeUrl, activeTitle).catch((e) =>
        console.error("open as app failed:", e),
      );
    });
    const unlistenAppShortcut = listen("create-app-shortcut", () => {
      if (!activeUrl) {
        console.error("desktop shortcut: no active tab URL");
        return;
      }
      void createSiteAppShortcut(activeUrl, activeTitle).catch((e) =>
        console.error("desktop shortcut failed:", e),
      );
    });
    return () => {
      unlistenPrint.then((fn) => fn());
      unlistenSavePdf.then((fn) => fn());
      unlistenReopenClosed.then((fn) => fn());
      unlistenScreenshot.then((fn) => fn());
      unlistenFullPageScreenshot.then((fn) => fn());
      unlistenOpenAsApp.then((fn) => fn());
      unlistenAppShortcut.then((fn) => fn());
    };
  }, [activeTabId, activeUrl, activeTitle, reopenLastClosedTab, openNewTab]);

  // Reading mode moved out of the toolbar into the overflow ("...") menu
  // (see OverflowMenuPanel.tsx) — same cross-webview reason as
  // print-page/save-as-pdf above, since that menu's items live in the
  // overlay webview and can't call toggleReading directly.
  useEffect(() => {
    const unlistenReading = listen("toggle-reading-mode", () => toggleReading());
    const unlistenInsight = listen("toggle-insight", () => setInsightOpen((v) => !v));
    // The page's right-click "Inspect": open, never close, on the element
    // that was clicked.
    const unlistenOpenInsight = listen<{ x: number; y: number } | null>("open-insight", (e) => {
      if (e.payload && typeof e.payload.x === "number") askInsight("inspectAt", e.payload.x, e.payload.y);
      else setInsightOpen(true);
    });
    // A message an extension asked to show (`driftPlugin.notifications.show`).
    // Headed by the extension's name, so it cannot pass for the browser's own.
    const unlistenPluginNotify = listen<{ plugin: string; title: string; body: string }>(
      "plugin-notify",
      (e) => {
        const { plugin, title, body } = e.payload;
        showNotice(body || title, title ? `${plugin}: ${title}` : plugin);
      },
    );
    return () => {
      unlistenReading.then((fn) => fn());
      unlistenInsight.then((fn) => fn());
      unlistenOpenInsight.then((fn) => fn());
      unlistenPluginNotify.then((fn) => fn());
    };
  }, [toggleReading, askInsight]);

  // A page's own permission request (camera/mic/location/notifications) can
  // fire for any tab, not just whichever one triggered address-bar UI, so
  // this listener is always mounted rather than tied to a particular
  // button's click handler — see src-tauri/src/permissions/native.rs, which
  // emits this only when the origin has no stored allow/deny yet.
  // Latest geometry for the prompt, read at show time rather than captured
  // in the listener's closure — the queue below can show a prompt long after
  // the event that queued it arrived, by which point the window may have
  // been resized or the chrome height changed.
  // The page's right edge, not the window's: with the reading or Insight
  // panel docked there the prompt used to open on top of that panel.
  const pageRight = windowSize.width - readingPanelInset - insightPanelInset;
  const promptLayoutRef = useRef({ width: pageRight, chromeHeight });
  useEffect(() => {
    promptLayoutRef.current = { width: pageRight, chromeHeight };
  }, [pageRight, chromeHeight]);

  useEffect(() => {
    const PROMPT_WIDTH = 320;
    const PROMPT_HEIGHT = 130;
    // A page asking for camera *and* microphone raises two separate
    // requests, and the overlay is a single webview showing a single panel
    // (see OverlayApp.tsx). Showing each request as it arrived meant the
    // second one replaced the first, which then sat unanswered until the
    // backend's 180s abandonment sweep auto-denied it — the user saw one
    // prompt, granted it, and the other permission silently failed. So
    // requests queue here and are shown one at a time.
    const queue: PermissionRequest[] = [];
    let showing: PermissionRequest | null = null;
    // Bounded so a page firing requests in a loop can't build an endless
    // prompt chain; the overflow is denied outright, which is what the
    // backend does with an abandoned request anyway.
    const MAX_QUEUED = 5;

    function showNext() {
      if (showing) return;
      const next = queue.shift();
      if (!next) return;
      showing = next;
      const { width, chromeHeight: top } = promptLayoutRef.current;
      void showOverlay(
        "permission-prompt",
        {
          left: width - PROMPT_WIDTH - 16,
          top: top + 8,
          width: PROMPT_WIDTH,
          height: PROMPT_HEIGHT,
        },
        next,
      );
    }

    const unlistenRequested = listen<PermissionRequest>("permission-requested", (event) => {
      if (queue.length >= MAX_QUEUED) {
        void respondToPermission(event.payload.requestId, false, false);
        return;
      }
      queue.push(event.payload);
      showNext();
    });

    // Another panel (a menu, the address-bar suggestions) taking the overlay
    // over doesn't answer the prompt — it just hides it. Put the request
    // back at the head of the queue so it reappears once that panel closes,
    // instead of being lost the way it used to be.
    const unlistenOpened = listen<{ kind: string }>("overlay-opened", (event) => {
      if (event.payload.kind !== "permission-prompt" && showing) {
        queue.unshift(showing);
        showing = null;
      }
    });

    // Emitted by hide_overlay — the prompt was answered (or whatever
    // displaced it was dismissed), so the overlay is free again.
    const unlistenClosed = listen("overlay-closed", () => {
      showing = null;
      showNext();
    });

    return () => {
      unlistenRequested.then((fn) => fn());
      unlistenOpened.then((fn) => fn());
      unlistenClosed.then((fn) => fn());
    };
  }, []);

  // While a pane's tab is being dragged (see SplitPaneHeader.tsx), hide
  // every currently-assigned pane's webview so the drop-target overlays
  // below have something to actually receive pointer events over — a native
  // content webview is a separate OS surface that would otherwise swallow
  // pointermove/pointerup before this chrome document ever sees them (and
  // this chrome document is exactly what the tracking effect below needs
  // those events to reach). Restored the instant the drag ends (dropped or
  // not); if it *was* dropped, the panes effect in useSplitView will
  // immediately re-show the (possibly reassigned) tabs anyway, so this only
  // visibly blanks anything for a cancelled drag.
  useEffect(() => {
    if (layout === "1x1") return;
    const assigned = paneTabIds.filter((id): id is string => id !== null);
    if (draggedSource) {
      assigned.forEach((id) => void setWebviewVisible(id, false));
    } else {
      assigned.forEach((id) => void setWebviewVisible(id, true));
    }
  }, [draggedSource, layout, paneTabIds]);

  // Drives pane-to-pane drag-and-drop with plain Pointer Events instead of
  // native HTML5 drag-and-drop — a real OS-level drag (DoDragDrop on
  // Windows) turned out to risk not terminating cleanly across this app's
  // several native webviews, which could leave the whole OS's pointer input
  // stuck captured (no other window focusable) until somehow resolved.
  // Pointer Events never leave the process, so there's nothing for the OS
  // to get stuck holding onto. Active only while a drag is in progress
  // (draggedSource set by SplitPaneHeader.tsx's onPointerDown).
  // Nothing is hovered when nothing is being dragged. Cleared as the render
  // notices the drag ending, rather than a frame later.
  // The key has to name the drag, not merely say that there is one:
  // `draggedSource` is an object, so interpolating it produced the constant
  // `"[object Object]"` for every drag there has ever been. Two drags in a
  // row therefore read as one unchanged key, and the hover left over from
  // the first would have survived into the second if the release between
  // them had not already passed through `null` on its own.
  useResetOnChange(
    `${draggedSource ? `${draggedSource.tabId}:${draggedSource.fromPaneIndex ?? ""}` : ""}\u0000${layout}`,
    () => {
      if (!draggedSource || layout === "1x1") setHoveredPaneIndex(null);
    },
  );

  useEffect(() => {
    if (!draggedSource || layout === "1x1") return;
    function paneIndexAt(clientX: number, clientY: number): number | null {
      // Pane rects are fractions of the content area, which in vertical tab
      // layout starts `sidebarInset` px in from the window's left edge (see
      // the content div's `marginLeft: sidebarInset` below) — clientX is
      // viewport-relative, so it has to be shifted back into the content
      // area's own coordinate space before comparing. Horizontal mode has
      // sidebarInset === 0, so this was a no-op there, which is why the bug
      // only showed up in vertical mode.
      const x = clientX - sidebarInset - insightLeftInset;
      const y = clientY - chromeHeight;
      for (let i = 0; i < paneRects.length; i++) {
        if (draggedSource!.fromPaneIndex === i) continue;
        const r = paneRects[i];
        const left = r.leftFrac * contentWidth;
        const top = r.topFrac * contentHeight;
        const width = r.widthFrac * contentWidth;
        const height = r.heightFrac * contentHeight;
        if (x >= left && x <= left + width && y >= top && y <= top + height) return i;
      }
      return null;
    }
    function handleMove(e: PointerEvent) {
      setHoveredPaneIndex(paneIndexAt(e.clientX, e.clientY));
    }
    function handleUp(e: PointerEvent) {
      const target = paneIndexAt(e.clientX, e.clientY);
      if (target !== null) {
        assignPane(target, draggedSource!.tabId, draggedSource!.fromPaneIndex ?? undefined);
      }
      setDraggedSource(null);
      setHoveredPaneIndex(null);
    }
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
    };
  }, [draggedSource, layout, paneRects, contentWidth, contentHeight, sidebarInset, insightLeftInset, chromeHeight, assignPane, setDraggedSource]);

  // The active tab's content webview is a native surface that composites on
  // top of this chrome webview within its rectangle. Settings is a genuine
  // full-page takeover, so it still hides the webview outright. An expanded
  // tab preview (see lib/chromeOverlay.ts) only needs the small rect it
  // actually occupies, so instead of hiding the whole webview for that, clip
  // just that rect out of it — the page (including any playing video) keeps
  // running unmoved underneath instead of shifting or going blank for as
  // long as the preview is open. The theme switcher and overflow menu used
  // to work the same way but now render into their own dedicated
  // always-on-top "overlay" webview instead (see components/Toolbar/OverflowMenu.tsx,
  // components/ThemeSwitcher/ThemeSwitcher.tsx, and src-tauri's
  // show_overlay/hide_overlay), so they no longer need any of this.
  // In split view, every pane's tab is a separate visible content webview —
  // not just activeTabId (whichever pane was last clicked/assigned). An
  // expanded preview's rect can land over *any* pane, not only the active
  // one, so every currently-shown tab needs the same notch clipped out of
  // it — otherwise whichever pane's webview happens to sit under the
  // preview (unclipped) paints over it, showing that pane's live page
  // instead of the intended tab's preview.
  const visibleTabIds =
    layout === "1x1"
      ? activeTabId
        ? [activeTabId]
        : []
      : paneTabIds.filter((id): id is string => id !== null);

  useEffect(() => {
    if (visibleTabIds.length === 0) return;
    if (anyModalOpen) {
      visibleTabIds.forEach((id) => void setWebviewVisible(id, false));
    } else {
      visibleTabIds.forEach((id) => {
        void setWebviewVisible(id, true);
        void setContentOverlay(id, overlayRect ?? NO_OVERLAY);
      });
    }
    return () => {
      // Only clears these tabs' clip (safe/idempotent even if they've since
      // been hidden by switching away). Does *not* also re-show them: this
      // cleanup fires on every dependency change, including a plain tab
      // switch — re-showing an outgoing tab raced switch_tab's own hide()
      // for it, and whichever ran last won, sometimes leaving the old tab
      // visible on top of the one just switched to.
      visibleTabIds.forEach((id) => void setContentOverlay(id, NO_OVERLAY));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anyModalOpen, overlayRect, visibleTabIds.join(",")]);

  // The other native surface that paints over a modal, for exactly the
  // reason the effect above hides the content webviews: a dropdown lives in
  // its own always-on-top webview (see lib/tauriApi.ts's showOverlay), so
  // opening the command palette while the "More" menu was up left that menu
  // floating on top of the dim backdrop, above the dialog.
  //
  // Dismissed rather than hidden, and it is the same thing here: the overlay
  // has one occupant at a time and no state worth restoring — a menu nobody
  // can see is not one anybody is still choosing from.
  useEffect(() => {
    if (anyModalOpen) void hideOverlay();
  }, [anyModalOpen]);

  // "Close this window?" is asked from the overlay, not as a dialog in this
  // window: a dialog here needs the page behind it hidden (it would paint
  // over the dialog), which stopped a playing video the moment someone only
  // reached for the close button. Above the page, the page stays live.
  const closePromptOpen = useOverlayOpen("close-window");
  const closePromptShown = useRef(false);
  useEffect(() => {
    if (closingTabCount === null) {
      closePromptShown.current = false;
      return;
    }
    const left = sidebarInset + insightLeftInset;
    const areaWidth = Math.max(window.innerWidth - left - readingPanelInset - insightPanelInset, 0);
    // The card is 400 wide; the rest is room for its shadow. The height is a
    // first guess the panel replaces with its real one.
    const width = Math.min(432, areaWidth);
    const height = 240;
    const top = chromeHeight + Math.max((window.innerHeight - chromeHeight - height) / 2, 0);
    void showOverlay(
      "close-window",
      { left: left + (areaWidth - width) / 2, top, width, height },
      { tabCount: closingTabCount },
    ).catch(() => answerClosePrompt(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [closingTabCount]);
  useEffect(() => {
    const unlisten = listen<{ confirmed: boolean }>("close-window-answer", (event) =>
      answerClosePrompt(event.payload.confirmed),
    );
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [answerClosePrompt]);
  // The panel going away without an answer (a click on the page, Escape) is
  // "keep browsing". Answering twice is harmless: the second is a no-op.
  useEffect(() => {
    if (closePromptOpen) closePromptShown.current = true;
    else if (closePromptShown.current && closingTabCount !== null) answerClosePrompt(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [closePromptOpen]);

  // The overflow menu's "Keyboard Shortcuts" item lives in the overlay
  // webview (a separate document — see components/Toolbar/OverflowMenu.tsx
  // and src/overlay/panels/OverflowMenuPanel.tsx), so it can't call
  // setShortcutsOpen directly; it emits this event instead. ("Settings" no
  // longer needs anything here: it's the `browser://settings` page now and
  // goes through "open-new-tab" like History and Bookmarks.)
  useEffect(() => {
    const unlistenShortcuts = listen("open-shortcuts", () => openShortcuts());
    return () => {
      unlistenShortcuts.then((fn) => fn());
    };
  }, [openShortcuts]);

  // A click on the browser's own interface closes the panel, as the stash
  // list's button does for itself: the panel is a separate always-on-top
  // webview and cannot see clicks landing in the chrome behind it.
  useEffect(() => {
    if (!shortcutsOpen) return;
    const close = () => void hideOverlay();
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [shortcutsOpen]);

  // The tab right-click context menu (src/overlay/panels/TabContextMenuPanel.tsx)
  // also lives in the overlay webview. Bookmarking is self-sufficient there
  // (backend-only, broadcasts its own change event), but pinning is local
  // React state and closing needs useTabs' bookkeeping, so those two route
  // back through this event instead.
  const tabsRef = useRef(tabs);
  // Written after the render rather than during it. Nothing reads this while
  // rendering — only the listener below, when an event arrives — and a ref
  // assigned mid-render makes what a component produces depend on when it
  // happened to run, which is what React's rule is about.
  // The tab menu's actions, read through a ref so the listener below is
  // registered once. With these as effect dependencies it was torn down and
  // re-registered on every change to the tab list (`duplicateTab` changes
  // with it), and each quick re-registration was a chance for Tauri to leak
  // the old listener -- see lib/tauriEventFix.ts -- after which one click ran
  // the action once per leaked copy.
  const tabActionsRef = useRef({
    togglePinned,
    closeTab,
    openNewTab,
    createGroup,
    addTabToGroup,
    removeTabFromGroup,
    duplicateTab,
    suspendTab,
    toggleSuspensionDisabled,
    toggleMuted,
    selectTab,
    activeTabId,
  });
  const pinnedRef = useRef(pinnedTabIds);
  useEffect(() => {
    tabsRef.current = tabs;
    pinnedRef.current = pinnedTabIds;
    tabActionsRef.current = {
      togglePinned,
      closeTab,
      openNewTab,
      createGroup,
      addTabToGroup,
      removeTabFromGroup,
      duplicateTab,
      suspendTab,
      toggleSuspensionDisabled,
      toggleMuted,
      selectTab,
      activeTabId,
    };
  });

  useEffect(() => {
    const unlisten = listen<{
      action:
        | "pin"
        | "unpin"
        | "close"
        | "close-others"
        | "open-incognito"
        | "duplicate"
        | "create-group"
        | "add-to-group"
        | "ungroup"
        | "suspend"
        | "toggle-suspension-disabled"
        | "mute"
        | "unmute";
      tabId: string;
      // Only present for "create-group"/"add-to-group" respectively.
      name?: string;
      color?: string;
      groupId?: string;
      url?: string;
    }>("tab-context-action", (event) => {
      const { action, tabId, name, color, groupId, url } = event.payload;
      const {
        togglePinned,
        closeTab,
        openNewTab,
        createGroup,
        addTabToGroup,
        removeTabFromGroup,
        duplicateTab,
        suspendTab,
        toggleSuspensionDisabled,
        toggleMuted,
        selectTab,
        activeTabId,
      } = tabActionsRef.current;
      if (action === "pin" || action === "unpin") togglePinned(tabId);
      else if (action === "close") void closeTab(tabId);
      else if (action === "close-others") {
        // Pinned tabs stay, as in every other browser: pinning is how a tab
        // is kept through exactly this kind of sweep.
        //
        // And the tab whose menu this is comes to the front first, as in
        // every browser. Closing the front tab along with the rest let focus
        // land on whichever survivor its close happened to pick — often a
        // pinned tab, not the one that was asked to stay.
        const doomed = tabsRef.current.filter((t) => t.id !== tabId && !pinnedRef.current.has(t.id));
        void (async () => {
          if (doomed.some((t) => t.id === activeTabId)) await selectTab(tabId).catch(() => {});
          for (const t of doomed) void closeTab(t.id);
        })();
      }
      // The browser's own pages (history, settings…) are not something to
      // reopen privately; their incognito counterpart is a private New Tab.
      else if (action === "open-incognito") void openNewTab(url?.startsWith("browser://") ? undefined : url, true);
      else if (action === "create-group") createGroup([tabId], name, color);
      else if (action === "add-to-group" && groupId) addTabToGroup(tabId, groupId);
      else if (action === "ungroup") removeTabFromGroup(tabId);
      else if (action === "duplicate") void duplicateTab(tabId);
      else if (action === "suspend") void suspendTab(tabId);
      else if (action === "toggle-suspension-disabled") toggleSuspensionDisabled(tabId);
      else if (action === "mute" || action === "unmute") toggleMuted(tabId);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  // Emitted by Rust's `pip_left` (see commands/media.rs) once a tab's
  // native Picture-in-Picture window closes. The user is free to switch
  // tabs while a video floats in its own OS-level PiP window — without
  // this, closing PiP (via its "back to tab" arrow or otherwise) left
  // whichever tab happened to be active on screen instead of returning to
  // the one the video actually belongs to.
  useEffect(() => {
    // `select-tab`: the same request from the overlay's media panel, which
    // cannot change the active tab itself.
    const unlisten = listen<string>("pip-return-to-tab", (event) => {
      void selectTab(event.payload);
    });
    const unlistenSelect = listen<string>("select-tab", (event) => {
      void selectTab(event.payload);
    });
    return () => {
      unlisten.then((fn) => fn());
      unlistenSelect.then((fn) => fn());
    };
  }, [selectTab]);

  // Same reason as "open-shortcuts" above: the overlay's "New incognito tab"
  // and "History" items can't call openNewTab directly (different webview,
  // different React tree) — creating a tab there instead of routing back
  // through useTabs' state would leave it invisible to the tab bar (never
  // added to `tabs`), unable to show a badge and effectively lost the
  // moment focus moved to any other tab.
  //
  // Opening one of the browser's own pages that is already open switches to
  // it instead of making a second copy — see `openNewTab` in useTabs.ts,
  // where that lives so every other entry point (the toolbar's Downloads
  // button, the trackers indicator, the command palette) behaves the same.
  useEffect(() => {
    const unlisten = listen<{ url?: string; incognito?: boolean }>("open-new-tab", (event) => {
      void openNewTab(event.payload.url, event.payload.incognito);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [openNewTab]);

  // Restoring a whole set of tabs, asked for by a plugin (the tab stashes
  // plugin, say).
  //
  // It has to come back here rather than being done there: that page runs in
  // its own webview and has no tab system, so it can open URLs but cannot
  // rebuild the groups they were in. `Stash.groups` is persisted precisely so
  // a grouped window comes back grouped, and doing this in the page would
  // have thrown it away — the one thing a stash has over a flat list of
  // links.
  useEffect(() => {
    const unlisten = listen<{ tabs: WorkspaceTab[]; groups: WorkspaceGroupData[] }>(
      "restore-stash",
      (event) => {
        void (async () => {
          const liveGroupIds = new Map<string, string>();
          for (const tab of event.payload.tabs) {
            const opened = await openNewTab(tab.url).catch(() => null);
            if (!opened || !tab.groupId) continue;
            const existing = liveGroupIds.get(tab.groupId);
            if (existing) {
              addTabToGroup(opened.id, existing);
            } else {
              const source = event.payload.groups.find((g) => g.id === tab.groupId);
              liveGroupIds.set(
                tab.groupId,
                createGroup([opened.id], source?.name, source?.color),
              );
            }
          }
        })();
      },
    );
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [openNewTab, createGroup, addTabToGroup]);

  // Shared by the horizontal layout's one toolbar row and the vertical
  // layout's two sidebar pieces (Toolbar's `part`).
  const toolbarProps = {
    addressInput,
    onAddressChange: setAddressInput,
    onAddressEditEnd: endAddressEdit,
    onNavigate: navigate,
    onBack: goBack,
    onForward: goForward,
    canGoBack: activeNav?.back ?? true,
    canGoForward: activeNav?.forward ?? true,
    onReload: reload,
    onStop: stop,
    onHome: goHome,
    isLoading: isActiveTabLoading,
    zoom,
    onZoomReset: resetZoom,
    blockedCount,
    currentUrl: activeTab?.url,
    currentTitle: activeTab?.title,
    gridLayout: layout,
    addressBarRef,
    activeTabId,
  };

  return (
    <div
      style={{ height: "100%", display: "flex", flexDirection: "column" }}
      // `Settings::compact_ui`. Only the row heights change, and they're CSS
      // variables (theme.css), so one attribute on the root drives the whole
      // chrome — while `layout_metrics` (Rust) and `chromeHeightFor` (TS)
      // subtract the same amount so the content webview keeps meeting the
      // chrome exactly.
      data-compact={settings.compactUi && settings.tabLayout !== "vertical" ? "" : undefined}
    >
      {/* Titlebar (with the horizontal tab strip inside it) and the vertical
          tab list are both browser chrome, so both go away in page
          fullscreen along with the toolbar rows below. */}
      {!pageFullscreen && <WindowControls />}
      {!pageFullscreen && settings.tabLayout === "vertical" && (
        <div
          data-sidebar
          style={{
            position: "fixed",
            left: 0,
            top: 0,
            width: sidebarInset,
            // Full window height, not just contentHeight — VerticalTabList
            // renders its own header (with the window controls that would
            // otherwise live in the now-absent titlebar row) at its top, so
            // it needs to span the whole window, not just the content rows
            // below where a titlebar would have been.
            height: windowSize.height,
            zIndex: 5,
          }}
        >
          <VerticalTabList
            top={<Toolbar {...toolbarProps} part="nav" />}
            bottom={<Toolbar {...toolbarProps} part="actions" />}
          />
        </div>
      )}
      {/* Vertical layout: no bookmarks row, the bar slides in over the page
          when the cursor touches the window's top edge. Private tabs have
          none of the ordinary session's bookmarks to show. */}
      {!pageFullscreen &&
        settings.tabLayout === "vertical" &&
        settings.showBookmarksBar &&
        !activeTab?.incognito && (
          <HoverBookmarksBar
            left={sidebarInset}
            onNavigate={navigate}
            onRunBookmarklet={runBookmarkletHere}
          />
        )}
      {/* Vertical mode's sidebar is a `position: fixed` overlay (not a flex
          sibling — see above), so it doesn't push these rows over on its
          own; marginLeft does that manually. Zero in horizontal mode.
          Unmounted entirely in page fullscreen — the page owns the window
          then, and nothing of the browser's own UI may show over it. */}
      {!pageFullscreen && (
      <div style={{ marginLeft: sidebarInset }}>
        {/* Vertical mode hosts the toolbar inside the sidebar instead. */}
        {settings.tabLayout !== "vertical" && <Toolbar {...toolbarProps} />}
        {/* Hiding it also shortens the chrome — `chromeHeightFor` and Rust's
            `layout_metrics` both account for the missing row, so the content
            webview grows to fill it. */}
        {settings.showBookmarksBar &&
          settings.tabLayout !== "vertical" &&
          (activeTab?.incognito ? (
            // A private tab shows none of the ordinary session's bookmarks,
            // but the row stays: Rust reserves its height from the setting
            // alone, and removing it here would leave a transparent strip
            // at the top of the page.
            <div
              aria-hidden
              style={{
                height: "var(--bookmarks-bar-height)",
                flexShrink: 0,
                background: "var(--bg-panel)",
                borderBottom: "1px solid var(--border-soft)",
              }}
            />
          ) : (
            <BookmarksBar onNavigate={navigate} onRunBookmarklet={runBookmarkletHere} />
          ))}
      </div>
      )}
      {/* Always painted, never transparent.
       *
       * The window itself is transparent (`transparent: true` in
       * tauri.conf.json, for the rounded corners of a frameless window), and
       * the native content webview covers this area — so while it is there,
       * this fill is invisible and costs nothing. The moments that matter
       * are the ones where it is *not* there, and there are more of them
       * than "a modal is open": the webview is hidden while a dialog is up,
       * torn down while a tab suspends, repositioned a beat after the window
       * is resized, and moved about as split view changes. Every one of
       * those left a gap of whatever pixels the app had painted last —
       * which, on a transparent window, is the desktop.
       *
       * This used to be switched to an opaque fill only while a modal was
       * open, and it flickered every time: the fill is painted by this
       * webview and the hide is a command travelling to Rust and back, so
       * for the frame between them the window really was see-through. There
       * is no ordering to get right if the fill is simply always there. */}
      <div
        style={{
          position: "relative",
          flex: 1,
          minHeight: 0,
          marginLeft: sidebarInset,
          background: "var(--bg-app)",
        }}
      >
        {/* Split view (lib/splitView.ts): a pane without an assigned tab has
            no content webview positioned over it (set_split_panes only
            positions/shows tabs that *are* assigned), so this area is free
            for chrome to render a picker directly into — no clipping trick
            needed, unlike the tab preview below. While a tab is being
            dragged, every pane (assigned or not) instead shows a drop
            target — the effect above hid the assigned ones' webviews so
            this DOM is actually reachable for the drop. Occupied panes
            otherwise show a small draggable header (SplitPaneHeader.tsx) —
            dropping one pane's header onto another swaps their tabs; the
            native webview is inset to leave room for it (see
            lib/splitView.ts's contentRectFor). */}
        {/* The page's own box inside this strip: shifted right by an Insight
            panel docked left, so pane chrome lines up with the webviews. */}
        <div
          style={{
            position: "absolute",
            left: insightLeftInset,
            top: 0,
            width: contentWidth,
            height: contentHeight,
            pointerEvents: "none",
          }}
        >
          <div style={{ pointerEvents: "auto" }}>
        {layout !== "1x1" &&
          paneRects.map((rect, i) => {
            const paneStyle = {
              position: "absolute" as const,
              left: rect.leftFrac * contentWidth,
              top: rect.topFrac * contentHeight,
              width: rect.widthFrac * contentWidth,
              height: rect.heightFrac * contentHeight,
            };
            // This window is itself `transparent: true` at the OS level
            // (tauri.conf.json) so it can have rounded corners — chrome's
            // own background is genuinely transparent to the desktop
            // wherever nothing else paints, not just "transparent down to
            // the content webview". A pane's content webview is inset from
            // `rect` (header + PANE_GUTTER_PX, see lib/splitView.ts) so a
            // divider always has real chrome to grab, but that leaves a
            // thin strip around every pane where nothing painted at all —
            // showing whatever's behind Drift's window (desktop, another
            // app) instead of Drift's own background. This backdrop, sized
            // to the *full* pane (not the inset content rect), fixes that;
            // the content webview simply paints over the middle of it.
            const backdrop = (
              <div
                key={`bg-${i}`}
                style={{ ...paneStyle, background: "var(--bg-app)" }}
              />
            );
            // The pane a drag *started* on keeps rendering its normal
            // header rather than a drop-target placeholder, purely so the
            // source pane doesn't visually flicker into "drop here" too.
            if (draggedSource && draggedSource.fromPaneIndex !== i) {
              const hovered = hoveredPaneIndex === i;
              return (
                <div key={i} style={{ display: "contents" }}>
                  {backdrop}
                  <div
                    style={{
                      ...paneStyle,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      background: hovered ? "var(--accent-soft)" : "transparent",
                      border: `2px dashed ${hovered ? "var(--accent)" : "var(--border-soft)"}`,
                      color: "var(--accent)",
                      fontSize: 12.5,
                      fontWeight: 600,
                      pointerEvents: "none",
                    }}
                  >
                    {hovered ? t("Drop here") : ""}
                  </div>
                </div>
              );
            }
            const paneTabId = paneTabIds[i];
            if (!paneTabId) {
              return (
                <div key={i} style={{ display: "contents" }}>
                  {backdrop}
                  <div style={paneStyle}>
                    <SplitPanePicker
                      tabs={tabs}
                      usedTabIds={paneTabIds}
                      onPick={(tabId) => assignPane(i, tabId)}
                    />
                  </div>
                </div>
              );
            }
            const paneTab = tabs.find((t) => t.id === paneTabId);
            if (!paneTab) return backdrop;
            const headerHeight = rect.heightFrac * contentHeight * PANE_HEADER_FRAC;
            return (
              <div key={i} style={{ display: "contents" }}>
                {backdrop}
                <div style={{ ...paneStyle, height: headerHeight, overflow: "visible" }}>
                  <SplitPaneHeader
                    tab={paneTab}
                    paneIndex={i}
                    onDragStart={(paneIndex) => setDraggedSource({ tabId: paneTabId, fromPaneIndex: paneIndex })}
                    onUnassign={unassignPane}
                  />
                </div>
              </div>
            );
          })}

        {layout !== "1x1" &&
          !draggedSource &&
          dividers.map((spec, i) => (
            <SplitDivider
              key={i}
              spec={spec}
              value={splits[spec.splitIndex]}
              contentWidth={contentWidth}
              contentHeight={contentHeight}
              onChange={(v) => setSplitValue(spec.splitIndex, v)}
            />
          ))}
          </div>
        </div>

        <ReadingPanel
          open={readingOpen}
          loading={readingLoading}
          content={readingContent}
          url={activeTab?.url}
          width={READING_PANEL_WIDTH_PX}
          height={contentHeight}
          fontScale={readingFontScale}
          onFontScaleChange={setReadingFontScale}
          onClose={toggleReading}
        />

        <InsightPanel
          open={insightShown}
          activeTabId={activeTabId ?? null}
          dock={insightDock}
          pageWidth={contentWidth}
          pageHeight={contentHeight}
          request={insightRequest}
          onDock={moveInsight}
          onClose={() => setInsightOpen(false)}
        />
      </div>
      {/* The expanded tab preview clips its own rect out of the content
          webview (see lib/chromeOverlay.ts) instead of hiding or moving it,
          so the page keeps rendering everywhere else. But this window is
          itself `transparent: true` at the OS level (tauri.conf.json) so it
          can have rounded corners — this chrome webview's own background is
          genuinely transparent to the desktop wherever nothing else paints,
          not just "transparent down to the content webview". Without this,
          any sliver of the clipped rect the preview's own markup doesn't
          cover pixel-for-pixel shows whatever's behind Drift's window on the
          desktop instead of Drift's own background. z-index keeps it behind
          the preview card itself (z-index: 1000) so this is only ever a
          backstop, never painted over the card. */}
      {overlayRect && (
        <div
          style={{
            position: "fixed",
            left: overlayRect.left,
            width: overlayRect.right - overlayRect.left,
            top: chromeHeight,
            height: overlayRect.extraTop,
            // The card's own colour, not the page background: the hole is a
            // pixel larger than the card (see TabCard), and that ring should
            // read as part of the card's edge.
            background: "var(--bg-panel)",
            zIndex: 1,
            pointerEvents: "none",
          }}
        />
      )}
      <SessionRestorePrompt />

      <PageDialogPrompt
        dialog={pageDialogs[0] ?? null}
        onAnswer={(answer) => {
          const current = pageDialogs[0];
          if (current) void answerPageDialog(current.id, answer);
          setPageDialogs((queue) => queue.slice(1));
        }}
      />
      <TaskManager open={taskManagerOpen} onClose={() => setTaskManagerOpen(false)} />
      <UnresponsivePrompt
        title={hungTabId ? (tabs.find((tab) => tab.id === hungTabId)?.title || t("This page")) : null}
        onWait={() => setHungTabId(null)}
        onReload={() => {
          if (hungTabId) void reloadPage(hungTabId);
          setHungTabId(null);
        }}
        onClose={() => {
          if (hungTabId) void closeTab(hungTabId);
          setHungTabId(null);
        }}
      />
      <HabitSuggestionPrompt />
      <CommandPalette
        open={paletteOpen}
        tabsOnly={paletteTabsOnly}
        onClose={() => setPaletteOpen(false)}
        onOpenShortcuts={openShortcuts}
        onToggleSplit={() => setLayout(layout === "1x1" ? "2col" : "1x1")}
      />
    </div>
  );
}

/** Puts the window on screen once the chrome has actually painted.
 *
 * Two nested frames rather than one: the effect runs after React commits, but
 * the commit has not been painted yet at that point, and revealing there
 * still shows an empty window for a frame. The second callback runs after the
 * frame containing the chrome has gone to the compositor.
 *
 * Lives in its own component so the reveal is not entangled with AppShell's
 * render — this must happen on the first paint whatever else is going on. */
function RevealWindowOnFirstPaint() {
  useEffect(() => {
    const outer = requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        void signalChromeReady();
      });
    });
    return () => cancelAnimationFrame(outer);
  }, []);
  return null;
}

function App() {
  return (
    // Nothing starts – no tab, no saved session – until the launch password,
    // if there is one, has been typed. See src/lock/LockGate.tsx.
    <LockGate>
      <TabSystemProvider>
        <RevealWindowOnFirstPaint />
        <AppShell />
      </TabSystemProvider>
    </LockGate>
  );
}

export default App;
