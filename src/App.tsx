import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { listen } from "./lib/events";
import { getCurrentWebview } from "@ipc/webview";
import { WindowControls } from "./components/WindowControls/WindowControls";
import { Toolbar } from "./components/Toolbar/Toolbar";
import { AddressBarHandle } from "./components/AddressBar/AddressBar";
import { BookmarksBar } from "./components/BookmarksBar/BookmarksBar";
import { SplitDivider } from "./components/SplitView/SplitDivider";
import { SplitPaneHeader } from "./components/SplitView/SplitPaneHeader";
import { lastPointer } from "./lib/dragGhost";
import { useNavigation } from "./hooks/useNavigation";
import { useAdblockStats } from "./hooks/useAdblockStats";
import { useAdblockWall } from "./hooks/useAdblockWall";
import { useZoom } from "./hooks/useZoom";
import { useGlobalShortcuts } from "./hooks/useGlobalShortcuts";
import { useResetOnChange } from "./hooks/useResetOnChange";
import { useOverlayOpen } from "./lib/overlayState";
import {
  hideOverlay,
  hideOverlayIf,
  setContentOverlay,
  setWebviewVisible,
  parkSplitPanes,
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
  detachTab,
  startAreaScreenshot,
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
} from "./lib/ipcApi";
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
import { READING_PANEL_WIDTH_PX, chromeHeightFor, sidebarInsetFor } from "./lib/chromeMetrics";
import { CollapsedTabRail } from "./components/TabBar/CollapsedTabRail";
import { useCornerColor } from "./lib/cornerColor";
import { useDragRegionArmed } from "./lib/dragRegionReady";
import { RAIL_EXPANDED_WIDTH_PX, useRailHover } from "./lib/railHover";
import { WindowControlButtons } from "./components/WindowControls/WindowControlButtons";
import { useInsightDock } from "./lib/insightDock";
import { setContentInsets } from "./lib/contentInsets";
import { VerticalTabList } from "./components/TabBar/VerticalTabList";
import { Collapse } from "./components/Collapse/Collapse";
import { SidebarResizeHandle } from "./components/TabBar/SidebarResizeHandle";
import { HoverBookmarksBar } from "./components/BookmarksBar/HoverBookmarksBar";
import { PANE_HEADER_PX } from "./lib/splitView";
import { zoneAt, zoneRect, type Zone } from "./lib/splitTree";
import { TabSystemProvider } from "./state/TabSystemContext";
import { LockGate } from "./lock/LockGate";
import { useTabSystem } from "./state/useTabSystem";
import { t, tabTitle } from "./i18n";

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

interface PermissionRequest {
  requestId: string;
  origin: string;
  kind: PermissionKind;
}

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
    patchSettings,
  } = useTabSystem();
  const activeTab = tabs.find((t) => t.id === activeTabId);
  useAdblockWall(activeTabId);
  const activeUrl = activeTab?.url;
  const activeTitle = activeTab?.title;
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
  const shortcutsOpen = useOverlayOpen("shortcuts");
  const openShortcuts = useCallback(() => void openSidePanel("shortcuts", settings), [settings]);
  const [insightOpen, setInsightOpen] = useState(false);
  const [pageDialogs, setPageDialogs] = useState<PageDialog[]>([]);
  useEffect(() => {
    const unlisten = listen<PageDialog>("page-dialog", (e) => setPageDialogs((queue) => [...queue, e.payload]));
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);
  useEffect(() => {
    if (pageDialogs.some((d) => !tabs.some((tab) => tab.id === d.tabId))) {
      setPageDialogs((queue) => queue.filter((d) => tabs.some((tab) => tab.id === d.tabId)));
    }
  }, [pageDialogs, tabs]);
  const firstDialogTab = pageDialogs[0]?.tabId;
  useEffect(() => {
    if (firstDialogTab && firstDialogTab !== activeTabId && tabs.some((tab) => tab.id === firstDialogTab)) {
      void selectTab(firstDialogTab);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstDialogTab]);
  const contextActions = useRef({ openNewTab, privateInFront: false, searchFor: (text: string, _incognito: boolean) => text });
  useEffect(() => {
    contextActions.current = {
      openNewTab,
      privateInFront: activeTab?.incognito === true,
      searchFor: (text: string, incognito: boolean) =>
        buildSearchUrl(
          text,
          activeSearchEngineId(settings, incognito),
          settings.customSearchUrl,
          settings.customEngines,
        ),
    };
  });
  useEffect(() => {
    const privateClick = (incognito: boolean | undefined) => incognito ?? contextActions.current.privateInFront;
    const openLink = listen<{ url: string; mode: "tab" | "window" | "incognito"; incognito?: boolean }>("context-open-link", (e) => {
      const { url, mode } = e.payload;
      const fromPrivate = privateClick(e.payload.incognito);
      if (mode === "tab") void contextActions.current.openNewTab(url, fromPrivate, true, true);
      else void openNewWindow(mode === "incognito" || fromPrivate, url).catch(reportFailure);
    });
    const search = listen<{ text: string; incognito?: boolean }>("context-search", (e) => {
      void contextActions.current.openNewTab(contextActions.current.searchFor(e.payload.text, privateClick(e.payload.incognito)), privateClick(e.payload.incognito), false, true);
    });
    return () => {
      openLink.then((fn) => fn());
      search.then((fn) => fn());
    };
  }, []);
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
  const [taskManagerOpen, setTaskManagerOpen] = useState(false);
  const [hungTabId, setHungTabId] = useState<string | null>(null);
  useEffect(() => {
    const unlisten = listen<{ id: string }>("tab-unresponsive", (e) => setHungTabId(e.payload.id));
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);
  useEffect(() => {
    if (hungTabId !== null && !tabs.some((tab) => tab.id === hungTabId)) setHungTabId(null);
  }, [hungTabId, tabs]);
  const [insightRequest, setInsightRequest] = useState<InsightRequest | null>(null);
  const askInsight = useCallback((kind: InsightRequest["kind"], x?: number, y?: number) => {
    setInsightOpen(true);
    setInsightRequest((prev) => ({ seq: (prev?.seq ?? 0) + 1, kind, x, y }));
  }, []);
  const { dock: insightDock, moveTo: moveInsight, resize: resizeInsight } = useInsightDock();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteTabsOnly, setPaletteTabsOnly] = useState(false);
  const [pageFullscreen, setPageFullscreen] = useState(false);
  useEffect(() => {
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
  const anyModalOpen =
    paletteOpen ||
    pendingSession !== null ||
    pendingHabitSites !== null ||
    hungTabId !== null ||
    taskManagerOpen ||
    pageDialogs.length > 0;
  const overlayRect = useChromeOverlayRect();
  const NO_OVERLAY = { extraTop: 0, top: 0, left: 0, right: 0, radius: 0 };
  const { layout, paneTabIds, paneRects, dividers, splits, toggleSplit, dropIntoSplit, removeFromSplit, splitWith, setSplitValue, whenSettled } =
    splitView;
  const leavePane = (tabId: string) => {
    if (tabId === activeTabId) {
      const stays = paneTabIds.find((id) => id !== tabId);
      if (stays) void selectTab(stays);
    }
    removeFromSplit(tabId);
  };
  useEffect(() => {
    if (layout === "1x1") return;
    const unlisten = listen<{ id: string }>("tab-page-focused", (event) => {
      const id = event.payload.id;
      if (id !== activeTabId && paneTabIds.includes(id)) void selectTab(id);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [layout, paneTabIds, activeTabId, selectTab]);

  const windowSize = useWindowSize();
  useCornerColor();
  const sidebarInset = pageFullscreen ? 0 : sidebarInsetFor(settings);
  const sidebarFolded = settings.tabLayout === "vertical" && settings.sidebarCollapsed;
  const railOpen = useRailHover();
  const [layoutMoving, setLayoutMoving] = useState<"layout" | "fold" | null>(null);
  const lastLayout = useRef(settings.tabLayout);
  const lastFolded = useRef(sidebarFolded);
  useEffect(() => {
    const layoutChanged = lastLayout.current !== settings.tabLayout;
    const foldChanged = lastFolded.current !== sidebarFolded;
    lastLayout.current = settings.tabLayout;
    lastFolded.current = sidebarFolded;
    if (!layoutChanged && !foldChanged) return;
    if (performance.now() < 2500) return;
    setLayoutMoving(layoutChanged ? "layout" : "fold");
    const timer = window.setTimeout(() => setLayoutMoving(null), 320);
    return () => window.clearTimeout(timer);
  }, [settings.tabLayout, sidebarFolded]);
  const dragArmed = useDragRegionArmed();
  const contentLeft = sidebarFolded && railOpen ? RAIL_EXPANDED_WIDTH_PX : sidebarInset;
  const readingPanelInset = readingOpen && !pageFullscreen ? READING_PANEL_WIDTH_PX : 0;
  const insightShown = insightOpen && !pageFullscreen;
  const insightPanelInset = insightShown && insightDock.side === "right" ? insightDock.size : 0;
  const insightLeftInset = insightShown && insightDock.side === "left" ? insightDock.size : 0;
  const insightBottomInset = insightShown && insightDock.side === "bottom" ? insightDock.size : 0;
  const contentWidth = Math.max(
    windowSize.width - contentLeft - insightLeftInset - readingPanelInset - insightPanelInset,
    0,
  );
  useEffect(() => {
    setContentInsets({
      right: readingPanelInset + insightPanelInset,
      left: insightLeftInset,
      bottom: insightBottomInset,
    });
  }, [readingPanelInset, insightPanelInset, insightLeftInset, insightBottomInset]);
  const chromeHeight = pageFullscreen ? 0 : chromeHeightFor(settings.tabLayout, {
        showBookmarksBar: settings.showBookmarksBar,
        compactUi: settings.compactUi,
        sidebarCollapsed: settings.sidebarCollapsed,
      });
  const contentHeight = Math.max(windowSize.height - chromeHeight - insightBottomInset, 0);
  const [dropHint, setDropHint] = useState<{ targetTabId: string; zone: Zone } | null>(null);
  const droppedRef = useRef(false);
  const [resizing, setResizing] = useState(false);
  const handleDividerDrag = useCallback((active: boolean) => {
    void parkSplitPanes(active);
    setResizing(active);
  }, []);

  const readingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const readingTabRef = useRef<string | null>(null);
  const startReadingExtraction = useCallback((tabId: string) => {
    readingTabRef.current = tabId;
    setReadingLoading(true);
    setReadingContent(null);
    if (readingTimeoutRef.current) clearTimeout(readingTimeoutRef.current);
    readingTimeoutRef.current = setTimeout(() => setReadingLoading(false), 6000);
    void openReadingMode(tabId).catch(() => setReadingLoading(false));
  }, []);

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

  useEffect(() => {
    if (!readingOpen || !activeTabId) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    startReadingExtraction(activeTabId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTabId]);

  const wasLoadingRef = useRef({ tabId: activeTabId, loading: isActiveTabLoading });
  useEffect(() => {
    const previous = wasLoadingRef.current;
    wasLoadingRef.current = { tabId: activeTabId, loading: isActiveTabLoading };
    const finished = previous.tabId === activeTabId && previous.loading && !isActiveTabLoading;
    if (!finished || !readingOpen || !activeTabId) return;
    startReadingExtraction(activeTabId);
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

  useEffect(() => {
    void setInsightPanelOpen(insightOpen, insightDock.side, insightDock.size);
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

  const addressBarRef = useRef<AddressBarHandle | null>(null);

  const mruWalkRef = useRef<{ order: string[]; at: number; time: number } | null>(null);
  const MRU_WALK_PAUSE_MS = 1000;

  const cycleTab = useCallback(
    async (delta: number) => {
      if (tabs.length < 2) return;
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
      const ready = tabs.filter((t) => !isPendingTabId(t.id));
      const current = ready.findIndex((t) => t.id === activeTabId);
      if (current === -1 || ready.length < 2) return;
      const next = (current + delta + ready.length) % ready.length;
      await selectTab(ready[next].id);
    },
    [tabs, activeTabId, selectTab, settings.ctrlTabRecentOrder, getRecentTabIds],
  );

  const FIND_BAR_WIDTH = 320;
  const FIND_BAR_HEIGHT = 36;
  const FIND_KIND = "find";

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
    onToggleSplit: toggleSplit,
    onCommandPalette: () => {
      setPaletteTabsOnly(false);
      setPaletteOpen((v) => !v);
    },
    onTabSearch: () => {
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
      const ready = tabs.filter((t) => !isPendingTabId(t.id));
      const index = position === "last" ? ready.length - 1 : position - 1;
      const target = ready[index];
      if (target) void selectTab(target.id);
    },
    onFocusAddressBar: () => {
      void getCurrentWebview().setFocus().catch(() => {});
      addressBarRef.current?.focus();
    },
    onBookmarkPage: () => addressBarRef.current?.toggleBookmark(),
  }, settings.customShortcuts);

  useEffect(() => {
    const unlistenPrint = listen("print-page", () => {
      if (activeTabId) void showPrintUI(activeTabId);
    });
    const unlistenSavePdf = listen("save-as-pdf", () => {
      if (activeTabId) void printToPdf(activeTabId);
    });
    const unlistenSavePage = listen("context-save-page", () => {
      if (activeTabId) void savePageAs(activeTabId);
    });
    const unlistenReopenClosed = listen("reopen-closed-tab", () => {
      void reopenLastClosedTab();
    });
    const unlistenScreenshot = listen("take-screenshot", () => {
      if (!activeTabId) return;
      void captureScreenshot(activeTabId)
        .then(() => openNewTab(SCREENSHOT_URL, false, false, true))
        .catch(() => {});
    });
    const unlistenAreaScreenshot = listen("take-area-screenshot", () => {
      if (activeTabId) void startAreaScreenshot().catch(() => {});
    });
    const unlistenAreaScreenshotDone = listen("screenshot-area-done", () => {
      void openNewTab(SCREENSHOT_URL, false, false, true);
    });
    const unlistenFullPageScreenshot = listen("take-full-page-screenshot", () => {
      if (!activeTabId) return;
      void captureFullPageScreenshot(activeTabId)
        .then((capture) => stitchFullPageCapture(capture))
        .then((dataUrl) => stashScreenshot(dataUrl))
        .then(() => openNewTab(SCREENSHOT_URL, false, false, true))
        .catch(() => {});
    });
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
      unlistenSavePage.then((fn) => fn());
      unlistenReopenClosed.then((fn) => fn());
      unlistenScreenshot.then((fn) => fn());
      unlistenFullPageScreenshot.then((fn) => fn());
      unlistenAreaScreenshot.then((fn) => fn());
      unlistenAreaScreenshotDone.then((fn) => fn());
      unlistenOpenAsApp.then((fn) => fn());
      unlistenAppShortcut.then((fn) => fn());
    };
  }, [activeTabId, activeUrl, activeTitle, reopenLastClosedTab, openNewTab]);

  useEffect(() => {
    const unlistenReading = listen("toggle-reading-mode", () => toggleReading());
    const unlistenInsight = listen("toggle-insight", () => setInsightOpen((v) => !v));
    const unlistenOpenInsight = listen<{ x: number; y: number } | null>("open-insight", (e) => {
      if (e.payload && typeof e.payload.x === "number") askInsight("inspectAt", e.payload.x, e.payload.y);
      else setInsightOpen(true);
    });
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

  const pageRight = windowSize.width - readingPanelInset - insightPanelInset;
  const promptLayoutRef = useRef({ width: pageRight, chromeHeight });
  useEffect(() => {
    promptLayoutRef.current = { width: pageRight, chromeHeight };
  }, [pageRight, chromeHeight]);

  useEffect(() => {
    const PROMPT_WIDTH = 320;
    const PROMPT_HEIGHT = 130;
    const queue: PermissionRequest[] = [];
    let showing: PermissionRequest | null = null;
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

    const unlistenReleased = listen<{ requestIds: string[] }>("permission-released", (event) => {
      const gone = new Set(event.payload.requestIds);
      for (let i = queue.length - 1; i >= 0; i--) if (gone.has(queue[i].requestId)) queue.splice(i, 1);
      if (showing && gone.has(showing.requestId)) {
        showing = null;
        void hideOverlayIf("permission-prompt");
      }
    });

    const unlistenOpened = listen<{ kind: string }>("overlay-opened", (event) => {
      if (event.payload.kind !== "permission-prompt" && showing) {
        queue.unshift(showing);
        showing = null;
      }
    });

    const unlistenClosed = listen("overlay-closed", () => {
      showing = null;
      showNext();
    });

    return () => {
      unlistenRequested.then((fn) => fn());
      unlistenReleased.then((fn) => fn());
      unlistenOpened.then((fn) => fn());
      unlistenClosed.then((fn) => fn());
    };
  }, []);

  const shownIds = layout === "1x1" ? (activeTabId ? [activeTabId] : []) : paneTabIds;
  useLayoutEffect(() => {
    if (!draggedSource) return;
    shownIds.forEach((id) => void setWebviewVisible(id, false));
    return () => {
      const show = () => shownIds.forEach((id) => void setWebviewVisible(id, true));
      if (!droppedRef.current) return show();
      droppedRef.current = false;
      setTimeout(() => whenSettled(show), 0);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draggedSource, shownIds.join(",")]);

  useResetOnChange(draggedSource ? `${draggedSource.tabId}:${draggedSource.fromPaneIndex ?? ""}` : "", () => {
    if (!draggedSource) setDropHint(null);
  });

  useEffect(() => {
    if (!draggedSource) return;
    const dragged = draggedSource;
    const frontPrivate = tabs.find((t) => t.id === activeTabId)?.incognito === true;
    const draggedPrivate = tabs.find((t) => t.id === dragged.tabId)?.incognito === true;
    const partner =
      dragged.tabId === activeTabId ? (tabs.find((t) => t.id !== activeTabId && !t.incognito)?.id ?? null) : frontPrivate ? null : activeTabId;
    const targets =
      draggedPrivate || frontPrivate
        ? []
        : layout === "1x1"
        ? partner
          ? [{ tabId: partner, rect: { leftFrac: 0, topFrac: 0, widthFrac: 1, heightFrac: 1 } }]
          : []
        : paneTabIds.map((tabId, i) => ({ tabId, rect: paneRects[i] }));
    function hintAt(clientX: number, clientY: number): { targetTabId: string; zone: Zone } | null {
      const u = (clientX - contentLeft - insightLeftInset) / (contentWidth || 1);
      const v = (clientY - chromeHeight) / (contentHeight || 1);
      for (const target of targets) {
        if (target.tabId === dragged.tabId) continue;
        const r = { left: target.rect.leftFrac, top: target.rect.topFrac, width: target.rect.widthFrac, height: target.rect.heightFrac };
        if (u >= r.left && u <= r.left + r.width && v >= r.top && v <= r.top + r.height) {
          return { targetTabId: target.tabId, zone: zoneAt(r, u, v) };
        }
      }
      return null;
    }
    function handleMove(e: PointerEvent) {
      const next = hintAt(e.clientX, e.clientY);
      setDropHint((prev) => (prev?.targetTabId === next?.targetTabId && prev?.zone === next?.zone ? prev : next));
    }
    function handleUp(e: PointerEvent) {
      const hint = hintAt(e.clientX, e.clientY);
      if (hint) {
        droppedRef.current = true;
        dropIntoSplit(dragged.tabId, hint.targetTabId, hint.zone);
      }
      setDraggedSource(null);
      setDropHint(null);
    }
    function cancel() {
      setDraggedSource(null);
      setDropHint(null);
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") cancel();
    }
    const here = lastPointer();
    setDropHint(hintAt(here.x, here.y));
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp, true);
    window.addEventListener("pointercancel", cancel, true);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", handleKey);
    };
  }, [draggedSource, layout, activeTabId, tabs, paneTabIds, paneRects, contentWidth, contentHeight, contentLeft, insightLeftInset, chromeHeight, dropIntoSplit, setDraggedSource]);

  const dragging = draggedSource !== null;
  const visibleTabIds =
    layout === "1x1"
      ? activeTabId
        ? [activeTabId]
        : []
      : paneTabIds.filter((id): id is string => id !== null);

  useEffect(() => {
    if (visibleTabIds.length === 0) return;
    if (anyModalOpen || dragging) {
      visibleTabIds.forEach((id) => void setWebviewVisible(id, false));
    } else {
      visibleTabIds.forEach((id) => {
        void setWebviewVisible(id, true);
        void setContentOverlay(id, overlayRect ?? NO_OVERLAY);
      });
    }
    return () => {
      visibleTabIds.forEach((id) => void setContentOverlay(id, NO_OVERLAY));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anyModalOpen, dragging, overlayRect, visibleTabIds.join(",")]);

  useEffect(() => {
    if (anyModalOpen) void hideOverlay();
  }, [anyModalOpen]);

  const closePromptOpen = useOverlayOpen("close-window");
  const closePromptShown = useRef(false);
  useEffect(() => {
    if (closingTabCount === null) {
      closePromptShown.current = false;
      return;
    }
    const left = sidebarInset + insightLeftInset;
    const areaWidth = Math.max(window.innerWidth - left - readingPanelInset - insightPanelInset, 0);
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
  useEffect(() => {
    if (closePromptOpen) closePromptShown.current = true;
    else if (closePromptShown.current && closingTabCount !== null) answerClosePrompt(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [closePromptOpen]);

  useEffect(() => {
    const unlistenShortcuts = listen("open-shortcuts", () => openShortcuts());
    const unlistenTaskManager = listen("open-task-manager", () => setTaskManagerOpen(true));
    return () => {
      unlistenShortcuts.then((fn) => fn());
      unlistenTaskManager.then((fn) => fn());
    };
  }, [openShortcuts]);

  useEffect(() => {
    if (!shortcutsOpen) return;
    const close = () => void hideOverlay();
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [shortcutsOpen]);

  const tabsRef = useRef(tabs);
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
    splitWith,
    removeFromSplit: leavePane,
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
      splitWith,
      removeFromSplit: leavePane,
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
        | "split-with"
        | "remove-from-split"
        | "open-in-new-window"
        | "mute"
        | "unmute";
      tabId: string;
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
        splitWith: addToSplit,
        removeFromSplit: leaveSplit,
      } = tabActionsRef.current;
      if (action === "pin" || action === "unpin") togglePinned(tabId);
      else if (action === "close") void closeTab(tabId);
      else if (action === "close-others") {
        const doomed = tabsRef.current.filter((t) => t.id !== tabId && !pinnedRef.current.has(t.id));
        void (async () => {
          if (doomed.some((t) => t.id === activeTabId)) await selectTab(tabId).catch(() => {});
          for (const t of doomed) void closeTab(t.id);
        })();
      }
      else if (action === "open-incognito") void openNewTab(url?.startsWith("browser://") ? undefined : url, true);
      else if (action === "create-group") createGroup([tabId], name, color);
      else if (action === "add-to-group" && groupId) addTabToGroup(tabId, groupId);
      else if (action === "ungroup") removeTabFromGroup(tabId);
      else if (action === "duplicate") void duplicateTab(tabId);
      else if (action === "suspend") void suspendTab(tabId);
      else if (action === "toggle-suspension-disabled") toggleSuspensionDisabled(tabId);
      else if (action === "open-in-new-window") {
        const scale = window.devicePixelRatio || 1;
        void detachTab(tabId, Math.round((window.screenX + 80) * scale), Math.round((window.screenY + 60) * scale)).catch(() => {});
      } else if (action === "split-with") addToSplit(tabId);
      else if (action === "remove-from-split") leaveSplit(tabId);
      else if (action === "mute" || action === "unmute") toggleMuted(tabId);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    const unlisten = listen<string>("pip-return-to-tab", (event) => {
      void selectTab(event.payload);
    });
    const unlistenSelect = listen<string>("select-tab", (event) => {
      if (!tabsRef.current.some((t) => t.id === event.payload)) return;
      void selectTab(event.payload);
    });
    return () => {
      unlisten.then((fn) => fn());
      unlistenSelect.then((fn) => fn());
    };
  }, [selectTab]);

  useEffect(() => {
    const unlisten = listen<{ url?: string; incognito?: boolean }>("open-new-tab", (event) => {
      void openNewTab(event.payload.url, event.payload.incognito);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [openNewTab]);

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
    addressBarRef,
    activeTabId,
  };

  return (
    <div
      style={{ height: "100%", display: "flex", flexDirection: "column" }}
      data-compact={(settings.compactUi && settings.tabLayout !== "vertical") || sidebarFolded ? "" : undefined}
      data-seamless={settings.tabLayout === "vertical" ? "" : undefined}
      data-layout-moving={layoutMoving ?? undefined}
    >
      {!pageFullscreen && <WindowControls />}
      {!pageFullscreen && settings.tabLayout === "vertical" && (
        <div
          data-sidebar
          style={{
            position: "fixed",
            left: 0,
            top: 0,
            width: sidebarFolded && railOpen ? RAIL_EXPANDED_WIDTH_PX : sidebarInset,
            transition: sidebarFolded || layoutMoving ? "width 170ms cubic-bezier(0.33, 1, 0.68, 1)" : undefined,
            height: windowSize.height,
            zIndex: 5,
          }}
        >
          {sidebarFolded ? (
            <CollapsedTabRail />
          ) : (
            <VerticalTabList
              top={<Toolbar {...toolbarProps} part="nav" />}
              bottom={<Toolbar {...toolbarProps} part="actions" />}
            />
          )}
        </div>
      )}
      {!pageFullscreen && settings.tabLayout === "vertical" && (
        <SidebarResizeHandle
          width={settings.sidebarWidth}
          collapsed={settings.sidebarCollapsed}
          inset={sidebarFolded && railOpen ? RAIL_EXPANDED_WIDTH_PX : sidebarInset}
          onResize={(next) => patchSettings({ sidebarWidth: next.width, sidebarCollapsed: next.collapsed })}
        />
      )}
      {!pageFullscreen &&
        settings.tabLayout === "vertical" &&
        !sidebarFolded &&
        settings.showBookmarksBar &&
        !activeTab?.incognito && (
          <HoverBookmarksBar
            left={sidebarInset}
            onNavigate={navigate}
            onRunBookmarklet={runBookmarkletHere}
          />
        )}
      {!pageFullscreen && (
      <div
        style={{
          marginLeft: sidebarFolded && railOpen ? RAIL_EXPANDED_WIDTH_PX : sidebarInset,
          transition: sidebarFolded || layoutMoving ? "margin-left 170ms cubic-bezier(0.33, 1, 0.68, 1)" : undefined,
        }}
      >
        {settings.tabLayout !== "vertical" && <Toolbar {...toolbarProps} />}
        <Collapse open={sidebarFolded}>
          <div style={{ display: "flex", alignItems: "center", background: "var(--bg-app)" }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <Toolbar {...toolbarProps} addressBarRef={sidebarFolded ? addressBarRef : undefined} />
            </div>
            <div
              aria-hidden
              data-drag-region={dragArmed || undefined}
              style={{ flex: "0 0 36px", alignSelf: "stretch" }}
            />
            <div style={{ flexShrink: 0, padding: "0 4px" }}>
              <WindowControlButtons />
            </div>
          </div>
        </Collapse>
        <Collapse
          open={
            settings.showBookmarksBar &&
            (settings.tabLayout !== "vertical" || sidebarFolded) &&
            !activeTab?.incognito
          }
        >
          <BookmarksBar onNavigate={navigate} onRunBookmarklet={runBookmarkletHere} />
        </Collapse>
      </div>
      )}
      <div
        style={{
          position: "relative",
          flex: 1,
          minHeight: 0,
          marginLeft: contentLeft,
        }}
      >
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
        {layout === "1x1" && draggedSource && (
          <div style={{ position: "absolute", left: 0, top: 0, width: contentWidth, height: contentHeight, background: "var(--bg-app)" }} />
        )}
        {layout !== "1x1" &&
          paneRects.map((rect, i) => {
            const paneStyle = {
              position: "absolute" as const,
              left: rect.leftFrac * contentWidth,
              top: rect.topFrac * contentHeight,
              width: rect.widthFrac * contentWidth,
              height: rect.heightFrac * contentHeight,
            };
            const paneTabId = paneTabIds[i];
            const paneTab = tabs.find((t) => t.id === paneTabId);
            const backdrop = resizing ? (
              <div
                key={`bg-${i}`}
                style={{
                  ...paneStyle,
                  background: "var(--accent-soft)",
                  border: "2px solid var(--accent)",
                  borderRadius: 8,
                  boxSizing: "border-box",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "var(--accent)",
                  fontSize: 12.5,
                  fontWeight: 600,
                }}
              >
                {(paneTab && tabTitle(paneTab)) || t("New Tab")}
              </div>
            ) : (
              <div key={`bg-${i}`} style={{ ...paneStyle, background: "var(--bg-app)" }} />
            );
            if (!paneTab) return backdrop;
            const headerHeight = Math.min(PANE_HEADER_PX, rect.heightFrac * contentHeight);
            return (
              <div key={i} style={{ display: "contents" }}>
                {backdrop}
                <div style={{ ...paneStyle, height: headerHeight, overflow: "visible" }}>
                  <SplitPaneHeader
                    tab={paneTab}
                    paneIndex={i}
                    onDragStart={(paneIndex) => setDraggedSource({ tabId: paneTabId, fromPaneIndex: paneIndex })}
                    onSelect={(paneIndex) => void selectTab(paneTabIds[paneIndex])}
                    onUnassign={(paneIndex) => leavePane(paneTabIds[paneIndex])}
                  />
                </div>
              </div>
            );
          })}

        {draggedSource &&
          dropHint &&
          (() => {
            const index = layout === "1x1" ? 0 : paneTabIds.indexOf(dropHint.targetTabId);
            const pane = layout === "1x1" ? { leftFrac: 0, topFrac: 0, widthFrac: 1, heightFrac: 1 } : paneRects[index];
            if (!pane) return null;
            const area = zoneRect({ left: pane.leftFrac, top: pane.topFrac, width: pane.widthFrac, height: pane.heightFrac }, dropHint.zone);
            return (
              <div
                style={{
                  position: "absolute",
                  left: area.left * contentWidth,
                  top: area.top * contentHeight,
                  width: area.width * contentWidth,
                  height: area.height * contentHeight,
                  background: "var(--accent-soft)",
                  border: "2px solid var(--accent)",
                  borderRadius: 8,
                  color: "var(--accent)",
                  fontSize: 12.5,
                  fontWeight: 600,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  pointerEvents: "none",
                }}
              >
                {dropHint.zone === "center" ? t("Swap here") : t("Drop here")}
              </div>
            );
          })()}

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
              onDragChange={handleDividerDrag}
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
      {overlayRect && (
        <div
          style={{
            position: "fixed",
            left: overlayRect.left,
            width: overlayRect.right - overlayRect.left,
            top: chromeHeight,
            height: overlayRect.extraTop,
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
        onToggleSplit={toggleSplit}
      />
    </div>
  );
}

const CAP_MS = 3500;

function RevealWindowOnFirstPaint() {
  const { tabs, loadingTabIds, pendingSession, settings } = useTabSystem();

  const asking = pendingSession !== null && !settings.restoreSessionWithoutAsking;
  const settled = tabs.length > 0 && (asking || (pendingSession === null && loadingTabIds.size === 0));

  const [painted, setPainted] = useState(false);
  const [capped, setCapped] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!settled) return;
    const timer = window.setTimeout(() => setLoaded(true), 350);
    return () => window.clearTimeout(timer);
  }, [settled]);

  useEffect(() => {
    const outer = requestAnimationFrame(() => requestAnimationFrame(() => setPainted(true)));
    const timer = window.setTimeout(() => setPainted(true), 40);
    const cap = window.setTimeout(() => setCapped(true), CAP_MS);
    return () => {
      cancelAnimationFrame(outer);
      window.clearTimeout(timer);
      window.clearTimeout(cap);
    };
  }, []);

  const saidRef = useRef(false);
  useEffect(() => {
    if (saidRef.current || !painted || !(loaded || capped)) return;
    saidRef.current = true;
    void signalChromeReady();
  }, [painted, loaded, capped]);
  return null;
}

function App() {
  return (
    <LockGate>
      <TabSystemProvider>
        <RevealWindowOnFirstPaint />
        <AppShell />
      </TabSystemProvider>
    </LockGate>
  );
}

export default App;
