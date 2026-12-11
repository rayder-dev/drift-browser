import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "../lib/events";
import { getCurrentWindow } from "@ipc/window";
import {
  Session,
  TabInfo,
  WorkspaceGroupData,
  WorkspaceTab,
  getHistory,
  getLastSession,
  listWindowTabs,
  getSettings,
  getThrottledTabs,
  listTabGroups,
  releaseTabThrottle,
  saveSession,
  sessionFlushed,
  saveTabGroups,
  saveWindowGeometry,
  setTabMuted,
  setTabPinned,
  setTabSuspensionDisabled,
  NEW_TAB_URL,
  isInternalPageUrl,
  pluginFrontendReply,
  takeLaunchUrl,
} from "../lib/ipcApi";
import { isPendingTabId } from "../lib/pendingTabs";
import { evictClosedTabs } from "../lib/thumbnailService";
import { useTabs } from "../hooks/useTabs";
import { useSettings } from "../hooks/useSettings";
import { Settings, SettingsPatch, setWebviewVisible } from "../lib/ipcApi";
import { showDragGhost } from "../lib/dragGhost";
import { tabTitle } from "../i18n";
import { useSplitView } from "../lib/splitView";
import { resolveInputToUrl } from "../lib/urlInput";
import { GROUP_COLORS } from "../lib/tabGroups";
import {
  computeHabitualSites,
  habitSuggestionShownToday,
  HabitSite,
  markHabitSuggestionShown,
} from "../lib/habitMemory";
import { TabSystemContext } from "./useTabSystem";
import { t } from "../i18n";
import { useResetOnChange } from "../hooks/useResetOnChange";
import { isMainWindow } from "../lib/windowLabel";

export interface TabGroup {
  id: string;
  name: string;
  color: string;
  collapsed: boolean;
  tabIds: string[];
}

export const SPLIT_GROUP_ID = "split-view";

export interface DraggedPaneSource {
  tabId: string;
  fromPaneIndex: number | null;
}

export interface TabSystemValue {
  tabs: TabInfo[];
  activeTabId: string | null;
  newTab: (incognito?: boolean) => Promise<TabInfo>;
  newIncognitoTab: () => Promise<TabInfo>;
  openNewTab: (
    url?: string,
    incognito?: boolean,
    background?: boolean,
    forceNew?: boolean,
  ) => Promise<TabInfo>;
  selectTab: (id: string) => Promise<void>;
  closeTab: (id: string) => Promise<void>;
  reopenLastClosedTab: () => Promise<void>;
  reorderTabs: (orderedIds: string[]) => void;
  getRecentTabIds: () => string[];
  buildWorkspaceSnapshot: () => {
    tabs: WorkspaceTab[];
    groups: WorkspaceGroupData[];
  };
  groups: TabGroup[];
  createGroup: (tabIds: string[], name?: string, color?: string) => string;
  addTabToGroup: (tabId: string, groupId: string) => void;
  removeTabFromGroup: (tabId: string) => void;
  toggleGroupCollapsed: (groupId: string) => void;
  renameGroup: (groupId: string, name: string) => void;
  focusGroup: (groupId: string) => void;
  pinnedTabIds: ReadonlySet<string>;
  togglePinned: (tabId: string) => void;
  loadingTabIds: ReadonlySet<string>;
  suspendedTabIds: ReadonlySet<string>;
  suspensionDisabledTabIds: ReadonlySet<string>;
  toggleSuspensionDisabled: (tabId: string) => void;
  mutedTabIds: ReadonlySet<string>;
  toggleMuted: (tabId: string) => void;
  audibleTabIds: ReadonlySet<string>;
  throttledTabIds: ReadonlyMap<string, number>;
  releaseThrottle: (tabId: string) => void;
  mediaTabIds: ReadonlySet<string>;
  tabFavicons: ReadonlyMap<string, string>;
  settings: Settings;
  patchSettings: (patch: SettingsPatch) => void;
  draggedSource: DraggedPaneSource | null;
  setDraggedSource: (source: DraggedPaneSource | null) => void;
  splitView: ReturnType<typeof useSplitView>;
  duplicateTab: (tabId: string) => Promise<void>;
  pendingSession: Session | null;
  closingTabCount: number | null;
  answerClosePrompt: (confirmed: boolean) => void;
  restorePendingSession: () => Promise<void>;
  dismissPendingSession: () => void;
  pendingHabitSites: HabitSite[] | null;
  openHabitSites: () => void;
  dismissHabitSites: () => void;
}

export function TabSystemProvider({ children }: { children: ReactNode }) {
  const {
    tabs: rawTabs,
    activeTabId,
    newTab: newTabRaw,
    newIncognitoTab,
    openNewTab,
    openRestoredTab,
    selectTab,
    closeTab,
    reopenLastClosedTab: reopenLastClosedTabRaw,
    getRecentTabIds,
    adoptWindowTabs,
  } = useTabs();
  const { settings, patch: patchSettings } = useSettings();

  const newTab = useCallback(
    (incognito?: boolean) => newTabRaw(!settings.focusNewBlankTab, incognito),
    [newTabRaw, settings.focusNewBlankTab],
  );
  const [order, setOrder] = useState<string[]>([]);
  const [groups, setGroups] = useState<TabGroup[]>([]);
  const [groupsLoaded, setGroupsLoaded] = useState(false);
  const [pinnedTabIds, setPinnedTabIds] = useState<Set<string>>(new Set());
  const [loadingTabIds, setLoadingTabIds] = useState<Set<string>>(new Set());
  const [suspendedTabIds, setSuspendedTabIds] = useState<Set<string>>(new Set());
  const [suspensionDisabledTabIds, setSuspensionDisabledTabIds] = useState<Set<string>>(new Set());
  const [mutedTabIds, setMutedTabIds] = useState<Set<string>>(new Set());
  const [audibleTabIds, setAudibleTabIds] = useState<Set<string>>(new Set());
  const [mediaTabIds, setMediaTabIds] = useState<Set<string>>(new Set());
  const [throttledTabIds, setThrottledTabIds] = useState<Map<string, number>>(new Map());
  const [tabFavicons, setTabFavicons] = useState<Map<string, string>>(new Map());
  const [draggedSource, setDraggedSourceState] = useState<DraggedPaneSource | null>(null);
  const inViewRef = useRef<string[]>([]);
  const dragLabelRef = useRef<(id: string) => string>(() => "");
  const stopGhostRef = useRef<(() => void) | null>(null);
  const setDraggedSource = useCallback((source: DraggedPaneSource | null) => {
    if (source) inViewRef.current.forEach((id) => void setWebviewVisible(id, false));
    stopGhostRef.current?.();
    stopGhostRef.current = source ? showDragGhost(dragLabelRef.current(source.tabId)) : null;
    setDraggedSourceState(source);
  }, []);
  useEffect(() => () => stopGhostRef.current?.(), []);
  const [pendingSession, setPendingSession] = useState<Session | null>(null);
  const [closingTabCount, setClosingTabCount] = useState<number | null>(null);
  const closeAnswerRef = useRef<((confirmed: boolean) => void) | null>(null);

  const answerClosePrompt = useCallback((confirmed: boolean) => {
    setClosingTabCount(null);
    const answer = closeAnswerRef.current;
    closeAnswerRef.current = null;
    answer?.(confirmed);
  }, []);

  const askBeforeClosing = useCallback((count: number) => {
    if (closeAnswerRef.current) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      closeAnswerRef.current = resolve;
      setClosingTabCount(count);
    });
  }, []);
  const pendingSessionRef = useRef<Session | null>(null);
  useEffect(() => {
    pendingSessionRef.current = pendingSession;
  });
  const placeholderTabIdRef = useRef<string | null>(null);
  const [pendingHabitSites, setPendingHabitSites] = useState<HabitSite[] | null>(null);
  const splitView = useSplitView(rawTabs, activeTabId, settings);
  dragLabelRef.current = (id) => {
    const tab = rawTabs.find((x) => x.id === id);
    return (tab && tabTitle(tab)) || t("New Tab");
  };
  inViewRef.current = splitView.layout === "1x1" ? (activeTabId ? [activeTabId] : []) : splitView.paneTabIds.filter((id): id is string => id !== null);

  useEffect(() => {
    void listTabGroups().then((loaded) => {
      setGroups(loaded);
      setGroupsLoaded(true);
    }).catch((e) => {
      console.warn("could not load tab groups:", e);
    });
  }, []);

  useEffect(() => {
    if (!groupsLoaded) return;
    void saveTabGroups(groups);
  }, [groups, groupsLoaded]);

  useEffect(() => {
    const unlisten = listen<{ id: string; muted: boolean }>("tab-muted-changed", (event) => {
      const { id, muted } = event.payload;
      setMutedTabIds((prev) => {
        if (prev.has(id) === muted) return prev;
        const next = new Set(prev);
        if (muted) next.add(id);
        else next.delete(id);
        return next;
      });
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    const unlisten = listen<{ id: string; url: string }>("tab-favicon", (event) => {
      const { id, url } = event.payload;
      setTabFavicons((prev) => {
        if ((prev.get(id) ?? "") === url) return prev;
        const next = new Map(prev);
        if (url) next.set(id, url);
        else next.delete(id);
        return next;
      });
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    const unlisten = listen<{ id: string; loading: boolean }>("tab-loading", (event) => {
      const { id, loading } = event.payload;
      setLoadingTabIds((prev) => {
        const next = new Set(prev);
        if (loading) next.add(id);
        else next.delete(id);
        return next;
      });
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    const unlisten = listen<{
      id: string;
      playing: boolean;
      everPlayed: boolean;
    }>("tab-audio-changed", (event) => {
      const { id, playing, everPlayed } = event.payload;
      setAudibleTabIds((prev) => {
        if (playing === prev.has(id)) return prev;
        const next = new Set(prev);
        if (playing) next.add(id);
        else next.delete(id);
        return next;
      });
      setMediaTabIds((prev) => {
        if (everPlayed === prev.has(id)) return prev;
        const next = new Set(prev);
        if (everPlayed) next.add(id);
        else next.delete(id);
        return next;
      });
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    void getThrottledTabs().then((throttled) => {
      setThrottledTabIds(new Map(throttled.map((tab) => [tab.id, tab.level])));
    });
    const unlisten = listen<{ id: string; level: number }>("tab-throttle-changed", (event) => {
      const { id, level } = event.payload;
      setThrottledTabIds((prev) => {
        if ((prev.get(id) ?? 0) === level) return prev;
        const next = new Map(prev);
        if (level > 0) next.set(id, level);
        else next.delete(id);
        return next;
      });
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  const releaseThrottle = useCallback((tabId: string) => {
    setThrottledTabIds((prev) => {
      if (!prev.has(tabId)) return prev;
      const next = new Map(prev);
      next.delete(tabId);
      return next;
    });
    void releaseTabThrottle(tabId);
  }, []);

  useEffect(() => {
    const unlistenSuspended = listen<{ id: string }>("tab-suspended", (event) => {
      setSuspendedTabIds((prev) => new Set(prev).add(event.payload.id));
    });
    const unlistenResumed = listen<{ id: string }>("tab-resumed", (event) => {
      setSuspendedTabIds((prev) => {
        if (!prev.has(event.payload.id)) return prev;
        const next = new Set(prev);
        next.delete(event.payload.id);
        return next;
      });
    });
    return () => {
      unlistenSuspended.then((fn) => fn());
      unlistenResumed.then((fn) => fn());
    };
  }, []);

  const openerRef = useRef(new Map<string, string>());
  const closedPositionsRef = useRef<{ url: string; index: number; pinned: boolean }[]>([]);
  const placementRef = useRef<{ id: string; index: number } | null>(null);
  const orderRef = useRef<string[]>([]);
  useEffect(() => {
    orderRef.current = order;
  }, [order]);

  useEffect(() => {
    const rawIds = rawTabs.map((t) => t.id);
    const rawSet = new Set(rawIds);
    const known = new Set(orderRef.current);
    const newIds = rawIds.filter((id) => !known.has(id));
    const newSet = new Set(newIds);
    const anchor = getRecentTabIds().find((id) => rawSet.has(id) && !newSet.has(id));
    const openers = openerRef.current;
    for (const id of openers.keys()) if (!rawSet.has(id)) openers.delete(id);
    if (anchor) for (const id of newIds) if (!openers.has(id)) openers.set(id, anchor);

    setOrder((prev) => {
      const prevSet = new Set(prev);
      const kept = prev.filter((id) => rawSet.has(id));
      const added = rawIds.filter((id) => !prevSet.has(id));
      if (kept.length === prev.length && added.length === 0) return prev;

      const placement = placementRef.current;
      if (placement && added.includes(placement.id)) {
        const rest = added.filter((id) => id !== placement.id);
        const at = Math.min(placement.index, kept.length);
        return [...kept.slice(0, at), placement.id, ...kept.slice(at), ...rest];
      }

      if (settings.tabLayout === "vertical" && added.length === 1) {
        let at = 0;
        while (at < kept.length && pinnedTabIds.has(kept[at])) at += 1;
        return [...kept.slice(0, at), added[0], ...kept.slice(at)];
      }

      if (settings.openNewTabNextToCurrent && anchor) {
        let at = kept.indexOf(anchor);
        if (at !== -1) {
          while (at + 1 < kept.length && openers.get(kept[at + 1]) === anchor) at += 1;
          return [...kept.slice(0, at + 1), ...added, ...kept.slice(at + 1)];
        }
      }
      return [...kept, ...added];
    });

    const openIds = new Set(rawTabs.map((t) => t.id));
    if (groupsLoaded) {
      setGroups((prev) => {
        const pruned = prev
          .map((g) => {
            const tabIds = g.tabIds.filter((id) => openIds.has(id));
            return tabIds.length === g.tabIds.length ? g : { ...g, tabIds };
          })
          .filter((g) => g.tabIds.length > 0);
        const unchanged = pruned.length === prev.length && pruned.every((g, i) => g === prev[i]);
        return unchanged ? prev : pruned;
      });
    }
    evictClosedTabs(openIds);
    setPinnedTabIds((prev) => {
      const next = new Set(Array.from(prev).filter((id) => openIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
    setSuspendedTabIds((prev) => {
      const next = new Set(Array.from(prev).filter((id) => openIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
    setSuspensionDisabledTabIds((prev) => {
      const next = new Set(Array.from(prev).filter((id) => openIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
    setMutedTabIds((prev) => {
      const next = new Set(Array.from(prev).filter((id) => openIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
    setAudibleTabIds((prev) => {
      const next = new Set(Array.from(prev).filter((id) => openIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
    setMediaTabIds((prev) => {
      const next = new Set(Array.from(prev).filter((id) => openIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
    setTabFavicons((prev) => {
      if (Array.from(prev.keys()).every((id) => openIds.has(id))) return prev;
      return new Map(Array.from(prev).filter(([id]) => openIds.has(id)));
    });
  }, [rawTabs, groupsLoaded, settings.openNewTabNextToCurrent, getRecentTabIds]);

  const tabs = useMemo(() => {
    const byId = new Map(rawTabs.map((t) => [t.id, t] as const));
    return order.map((id) => byId.get(id)).filter((t): t is TabInfo => Boolean(t));
  }, [order, rawTabs]);

  const splitPaneKey = splitView.paneTabIds.join(",");
  useEffect(() => {
    const activeIds = splitPaneKey === "" ? [] : splitPaneKey.split(",").filter((id) => id !== "");
    if (activeIds.length < 2) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setGroups((prev) =>
        prev.some((g) => g.id === SPLIT_GROUP_ID)
          ? prev.filter((g) => g.id !== SPLIT_GROUP_ID)
          : prev,
      );
      return;
    }
    setGroups((prev) => [
      ...prev.filter((g) => g.id !== SPLIT_GROUP_ID),
      {
        id: SPLIT_GROUP_ID,
        name: t("Split view"),
        color: "#3454D1",
        collapsed: false,
        tabIds: activeIds,
      },
    ]);
    setOrder((prev) => {
      const activeSet = new Set(activeIds);
      const rest = prev.filter((id) => !activeSet.has(id));
      const pinnedFirst = [...rest.filter((id) => pinnedTabIds.has(id)), ...activeIds.filter((id) => pinnedTabIds.has(id))];
      const others = rest.filter((id) => !pinnedTabIds.has(id));
      return [...pinnedFirst, ...activeIds.filter((id) => !pinnedTabIds.has(id)), ...others];
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [splitPaneKey]);

  const reorderTabs = useCallback((orderedIds: string[]) => {
    setOrder((prev) => [...orderedIds, ...prev.filter((id) => !orderedIds.includes(id))]);
  }, []);

  const createGroup = useCallback((tabIds: string[], name = t("New group"), color?: string) => {
    const id = crypto.randomUUID();
    setGroups((prev) => {
      const resolvedColor = color ?? GROUP_COLORS[prev.length % GROUP_COLORS.length];
      return [...prev, { id, name, color: resolvedColor, collapsed: false, tabIds }];
    });
    return id;
  }, []);

  const addTabToGroup = useCallback((tabId: string, groupId: string) => {
    setGroups((prev) =>
      prev.map((g) => {
        if (g.id === groupId) {
          return g.tabIds.includes(tabId) ? g : { ...g, tabIds: [...g.tabIds, tabId] };
        }
        return { ...g, tabIds: g.tabIds.filter((id) => id !== tabId) };
      }),
    );
  }, []);

  const removeTabFromGroup = useCallback((tabId: string) => {
    setGroups((prev) =>
      prev
        .map((g) => ({ ...g, tabIds: g.tabIds.filter((id) => id !== tabId) }))
        .filter((g) => g.tabIds.length > 0),
    );
  }, []);

  const toggleGroupCollapsed = useCallback(
    (groupId: string) => {
      const group = groups.find((g) => g.id === groupId);
      if (!group) return;
      const collapsing = !group.collapsed;
      if (collapsing && activeTabId && group.tabIds.includes(activeTabId)) {
        const index = tabs.findIndex((tab) => tab.id === activeTabId);
        const outside = tabs
          .map((tab, i) => ({ tab, distance: Math.abs(i - index) }))
          .filter(({ tab }) => !group.tabIds.includes(tab.id))
          .sort((x, y) => x.distance - y.distance)[0];
        if (!outside) return;
        void selectTab(outside.tab.id);
      }
      setGroups((prev) =>
        prev.map((g) => (g.id === groupId ? { ...g, collapsed: collapsing } : g)),
      );
    },
    [groups, activeTabId, tabs, selectTab],
  );

  useResetOnChange(activeTabId, () => {
    if (!activeTabId) return;
    if (!groups.some((g) => g.collapsed && g.tabIds.includes(activeTabId))) return;
    setGroups((prev) =>
      prev.map((g) =>
        g.collapsed && g.tabIds.includes(activeTabId) ? { ...g, collapsed: false } : g,
      ),
    );
  });

  const renameGroup = useCallback((groupId: string, name: string) => {
    setGroups((prev) => prev.map((g) => (g.id === groupId ? { ...g, name } : g)));
  }, []);

  const focusGroup = useCallback(
    (groupId: string) => {
      setGroups((prev) =>
        prev.map((g) => (g.id === SPLIT_GROUP_ID ? g : { ...g, collapsed: g.id !== groupId })),
      );
      const target = groups.find((g) => g.id === groupId);
      if (target && target.tabIds.length > 0 && !target.tabIds.includes(activeTabId ?? "")) {
        void selectTab(target.tabIds[0]);
      }
    },
    [groups, activeTabId, selectTab],
  );

  const applyRestoredTabSet = useCallback(
    (opened: TabInfo[], savedTabs: WorkspaceTab[], savedGroups: WorkspaceGroupData[]) => {
      const newlyPinned: string[] = [];
      savedTabs.forEach((st, i) => {
        const tab = opened[i];
        if (tab && st.pinned) {
          newlyPinned.push(tab.id);
          void setTabPinned(tab.id, true);
        }
      });
      if (newlyPinned.length > 0) {
        setPinnedTabIds((prev) => new Set([...prev, ...newlyPinned]));
      }

      const byGroup = new Map<string, string[]>();
      savedTabs.forEach((st, i) => {
        const tab = opened[i];
        if (tab && st.groupId) {
          const arr = byGroup.get(st.groupId) ?? [];
          arr.push(tab.id);
          byGroup.set(st.groupId, arr);
        }
      });
      if (byGroup.size > 0) {
        setGroups((prev) => [
          ...prev,
          ...savedGroups
            .filter((g) => byGroup.has(g.id))
            .map((g) => ({
              id: crypto.randomUUID(),
              name: g.name,
              color: g.color,
              collapsed: g.collapsed,
              tabIds: byGroup.get(g.id) ?? [],
            })),
        ]);
      }
    },
    [],
  );

  const buildWorkspaceSnapshot = useCallback((): {
    tabs: WorkspaceTab[];
    groups: WorkspaceGroupData[];
  } => {
    const persistable = tabs.filter((t) => !t.incognito && t.url !== NEW_TAB_URL);
    const workspaceTabs: WorkspaceTab[] = persistable.map((t) => ({
      url: t.url,
      title: t.title,
      pinned: pinnedTabIds.has(t.id),
      groupId: groups.find((g) => g.id !== SPLIT_GROUP_ID && g.tabIds.includes(t.id))?.id ?? null,
    }));
    const referenced = new Set(workspaceTabs.map((t) => t.groupId).filter(Boolean));
    const workspaceGroups: WorkspaceGroupData[] = groups
      .filter((g) => g.id !== SPLIT_GROUP_ID && referenced.has(g.id))
      .map((g) => ({
        id: g.id,
        name: g.name,
        color: g.color,
        collapsed: g.collapsed,
      }));
    return { tabs: workspaceTabs, groups: workspaceGroups };
  }, [tabs, groups, pinnedTabIds]);

  const SESSION_SAVE_DEBOUNCE_MS = 4000;
  const SESSION_SAVE_MAX_WAIT_MS = 30_000;

  const lastSavedRef = useRef<string>("");
  const lastSavedAtRef = useRef<number>(0);
  const sawRealTabsRef = useRef(false);
  useEffect(() => {
    const snapshot = buildWorkspaceSnapshot();
    if (snapshot.tabs.length > 0) sawRealTabsRef.current = true;
    if (!sawRealTabsRef.current) return;
    if (pendingSession && snapshot.tabs.length === 0) return;
    const serialised = JSON.stringify(snapshot);
    if (serialised === lastSavedRef.current) return;

    if (lastSavedAtRef.current === 0) lastSavedAtRef.current = Date.now();
    const overdue = Date.now() - lastSavedAtRef.current >= SESSION_SAVE_MAX_WAIT_MS;
    const timer = window.setTimeout(() => {
      lastSavedRef.current = serialised;
      lastSavedAtRef.current = Date.now();
      void saveSession(snapshot.tabs, snapshot.groups).catch((e) => {
        console.error("[session] periodic save failed", e);
      });
    }, overdue ? 0 : SESSION_SAVE_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [buildWorkspaceSnapshot, pendingSession]);

  const pluginHostRef = useRef<{
    snapshot: (scope: string) => { tabs: unknown[]; groups: unknown[] };
    close: (ids: string[]) => Promise<void>;
  } | null>(null);
  useEffect(() => {
    pluginHostRef.current = {
      snapshot: (scope) => {
        const chosen = tabs.filter(
          (t) =>
            !t.incognito &&
            !isInternalPageUrl(t.url) &&
            !pinnedTabIds.has(t.id) &&
            (scope !== "active" || t.id === activeTabId),
        );
        const snapshotTabs = chosen.map((t) => ({
          id: t.id,
          url: t.url,
          title: t.title,
          pinned: false,
          groupId:
            groups.find((g) => g.id !== SPLIT_GROUP_ID && g.tabIds.includes(t.id))?.id ?? null,
        }));
        const referenced = new Set(snapshotTabs.map((t) => t.groupId).filter(Boolean));
        const snapshotGroups = groups
          .filter((g) => g.id !== SPLIT_GROUP_ID && referenced.has(g.id))
          .map((g) => ({
            id: g.id,
            name: g.name,
            color: g.color,
            collapsed: g.collapsed,
          }));
        return { tabs: snapshotTabs, groups: snapshotGroups };
      },
      close: async (ids) => {
        const closing = new Set(ids);
        const doomed = tabs.filter((t) => closing.has(t.id));
        if (doomed.length === 0) return;
        if (tabs.every((t) => closing.has(t.id))) await openNewTab();
        for (const tab of doomed) {
          await closeTab(tab.id);
        }
      },
    };
  });

  useEffect(() => {
    const unlistenSnapshot = listen<{ requestId: string; scope: string }>(
      "plugin-tabs-snapshot",
      (event) => {
        const answer = pluginHostRef.current?.snapshot(event.payload.scope) ?? {
          tabs: [],
          groups: [],
        };
        void pluginFrontendReply(event.payload.requestId, answer);
      },
    );
    const unlistenClose = listen<{ ids: string[] }>("plugin-close-tabs", (event) => {
      void pluginHostRef.current?.close(event.payload.ids);
    });
    return () => {
      void unlistenSnapshot.then((off) => off());
      void unlistenClose.then((off) => off());
    };
  }, []);

  const [bootstrapDone, setBootstrapDone] = useState(false);
  useEffect(() => {
    if (!bootstrapDone || rawTabs.length > 0) return;
    const timer = window.setTimeout(() => {
      console.warn("[tabs] window has no tabs; opening one so the chrome stays usable");
      void openNewTab().catch((e) => console.error("[tabs] recovery tab failed", e));
    }, 600);
    return () => window.clearTimeout(timer);
  }, [bootstrapDone, rawTabs.length, openNewTab]);

  const duplicateTab = useCallback(
    async (tabId: string) => {
      const tab = tabs.find((t) => t.id === tabId);
      if (!tab) return;
      await openNewTab(tab.url, tab.incognito, false, true);
    },
    [tabs, openNewTab],
  );

  const openStartupTab = useCallback(
    async (url?: string): Promise<TabInfo | null> => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          return await openNewTab(url);
        } catch (e) {
          console.error(`[startup] tab attempt ${attempt + 1} failed`, e);
          await new Promise((resolve) => window.setTimeout(resolve, 250));
        }
      }
      return null;
    },
    [openNewTab],
  );

  const bootstrappedRef = useRef(false);
  useEffect(() => {
    if (bootstrappedRef.current) return;
    bootstrappedRef.current = true;

    void (async () => {
      if (!isMainWindow()) {
        const own = await listWindowTabs().catch(() => null);
        if (own && own.tabs.length > 0) {
          adoptWindowTabs(own.tabs, own.active);
          const add = (ids: string[] | undefined) => (prev: Set<string>) => (ids && ids.length > 0 ? new Set([...prev, ...ids]) : prev);
          setPinnedTabIds(add(own.pinned));
          setMutedTabIds(add(own.muted));
          setSuspensionDisabledTabIds(add(own.suspensionDisabled));
        } else await openStartupTab(own?.startUrl ?? undefined);
        setBootstrapDone(true);
        return;
      }
      const startupSettings = await getSettings().catch(() => null);
      let sessionOffered = false;
      if (startupSettings?.restoreLastSessionOnLaunch) {
        const session = await getLastSession().catch(() => null);
        const realTabs = session?.tabs.filter((t) => t.url !== NEW_TAB_URL) ?? [];
        if (session && realTabs.length > 0) {
          setPendingSession(session);
          sessionOffered = true;
        }
      }
      const resolve = (input: string) =>
        resolveInputToUrl(
          input,
          startupSettings?.searchEngine ?? "google",
          startupSettings?.customSearchUrl ?? "",
          startupSettings?.customEngines,
        );
      const mode = startupSettings?.startupMode ?? "new-tab";
      const pages = (startupSettings?.startupPages ?? []).filter((p) => p.trim().length > 0);
      const homepage = startupSettings?.homepage;

      const launched = await takeLaunchUrl().catch(() => null);

      let startupUrl: string | undefined;
      if (launched) {
        startupUrl = launched;
      } else if (!sessionOffered && mode === "homepage" && homepage && homepage !== NEW_TAB_URL) {
        startupUrl = resolve(homepage);
      } else if (!sessionOffered && mode === "pages" && pages.length > 0) {
        startupUrl = resolve(pages[0]);
      }
      const placeholder = await openStartupTab(startupUrl);
      placeholderTabIdRef.current = launched ? null : (placeholder?.id ?? null);
      setBootstrapDone(true);

      if (!launched && !sessionOffered && mode === "pages") {
        for (const page of pages.slice(1)) {
          await openNewTab(resolve(page)).catch(() => null);
        }
      }

      if (
        !sessionOffered &&
        startupSettings?.habitSuggestionsEnabled &&
        !habitSuggestionShownToday()
      ) {
        const history = await getHistory(undefined, 5000).catch(() => []);
        const habitSites = computeHabitualSites(history, new Date());
        if (habitSites.length > 0) {
          setPendingHabitSites(habitSites);
          markHabitSuggestionShown();
        }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const restorePendingSession = useCallback(async () => {
    const session = pendingSessionRef.current;
    if (!session) return;
    setPendingSession(null);

    const opened: TabInfo[] = [];
    const restoredEntries: WorkspaceTab[] = [];
    for (const savedTab of session.tabs) {
      try {
        const tab =
          opened.length === 0
            ? await openNewTab(savedTab.url, false)
            : settings.restoreTabsAwake
              ? await openNewTab(savedTab.url, false, true)
              : await openRestoredTab(savedTab.url, savedTab.title, false);
        opened.push(tab);
        restoredEntries.push(savedTab);
      } catch {
        void 0;
      }
    }
    if (opened.length === 0) return;
    applyRestoredTabSet(opened, restoredEntries, session.groups);

    const placeholderId = placeholderTabIdRef.current;
    placeholderTabIdRef.current = null;
    if (placeholderId) {
      await closeTab(placeholderId).catch(() => {});
    }
  }, [openNewTab, openRestoredTab, applyRestoredTabSet, closeTab, settings.restoreTabsAwake]);

  useEffect(() => {
    if (!bootstrapDone || !pendingSession || !settings.restoreSessionWithoutAsking) return;
    void restorePendingSession();
  }, [bootstrapDone, pendingSession, settings.restoreSessionWithoutAsking, restorePendingSession]);

  const dismissPendingSession = useCallback(() => {
    setPendingSession(null);
  }, []);

  const openHabitSites = useCallback(() => {
    const sites = pendingHabitSites;
    setPendingHabitSites(null);
    if (!sites) return;
    void (async () => {
      for (const site of sites) await openNewTab(site.url).catch(() => null);
    })();
  }, [pendingHabitSites, openNewTab]);

  const dismissHabitSites = useCallback(() => {
    setPendingHabitSites(null);
  }, []);

  const snapshotRef = useRef(buildWorkspaceSnapshot);
  const closeGuardRef = useRef({
    tabCount: rawTabs.length,
    warn: settings.warnClosingMultipleTabs,
  });
  useEffect(() => {
    snapshotRef.current = buildWorkspaceSnapshot;
    closeGuardRef.current = {
      tabCount: rawTabs.length,
      warn: settings.warnClosingMultipleTabs,
    };
  });
  useEffect(() => {
    const appWindow = getCurrentWindow();
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    let closing = false;
    let letThrough = false;
    void appWindow
      .onCloseRequested(async (event) => {
        if (letThrough) return;
        if (closing) {
          event.preventDefault();
          return;
        }
        closing = true;
        event.preventDefault();

        if (closeGuardRef.current.warn && closeGuardRef.current.tabCount > 1) {
          const confirmed = await askBeforeClosing(closeGuardRef.current.tabCount).catch(
            () => true,
          );
          if (!confirmed) {
            closing = false;
            return;
          }
        }

        try {
          const snapshot = snapshotRef.current();
          if (snapshot.tabs.length > 0 || (sawRealTabsRef.current && !pendingSessionRef.current)) {
            await saveSession(snapshot.tabs, snapshot.groups);
          }
        } catch (e) {
          console.error("[session] failed to save on close", e);
        }

        try {
          if (isMainWindow()) await saveWindowGeometry();
        } catch (e) {
          console.error("[window] failed to save geometry", e);
        }

        try {
          await appWindow.destroy();
        } catch (e) {
          console.error("[window] destroy failed, falling back to close", e);
          letThrough = true;
          void appWindow.close();
        }
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [askBeforeClosing]);

  useEffect(() => {
    const unlisten = listen("flush-session", async () => {
      try {
        const snapshot = snapshotRef.current();
        if (snapshot.tabs.length > 0 || (sawRealTabsRef.current && !pendingSessionRef.current)) {
          await saveSession(snapshot.tabs, snapshot.groups);
        }
        if (isMainWindow()) await saveWindowGeometry();
      } catch (e) {
        console.error("[session] failed to save before switching profile", e);
      }
      void sessionFlushed();
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  const togglePinned = useCallback(
    (tabId: string) => {
      const pinned = !pinnedTabIds.has(tabId);
      setPinnedTabIds((prev) => {
        const next = new Set(prev);
        if (pinned) next.add(tabId);
        else next.delete(tabId);
        return next;
      });
      setOrder((prev) => {
        const rest = prev.filter((id) => id !== tabId);
        if (pinned) return [tabId, ...rest];
        let at = 0;
        while (at < rest.length && pinnedTabIds.has(rest[at])) at += 1;
        return [...rest.slice(0, at), tabId, ...rest.slice(at)];
      });
      void setTabPinned(tabId, pinned);
    },
    [pinnedTabIds],
  );

  const toggleSuspensionDisabled = useCallback(
    (tabId: string) => {
      const disabled = !suspensionDisabledTabIds.has(tabId);
      setSuspensionDisabledTabIds((prev) => {
        const next = new Set(prev);
        if (disabled) next.add(tabId);
        else next.delete(tabId);
        return next;
      });
      void setTabSuspensionDisabled(tabId, disabled);
    },
    [suspensionDisabledTabIds],
  );

  const toggleMuted = useCallback(
    (tabId: string) => {
      const muted = !mutedTabIds.has(tabId);
      setMutedTabIds((prev) => {
        const next = new Set(prev);
        if (muted) next.add(tabId);
        else next.delete(tabId);
        return next;
      });
      void setTabMuted(tabId, muted);
    },
    [mutedTabIds],
  );

  const successorOf = useCallback(
    (id: string): string | undefined => {
      const index = tabs.findIndex((tab) => tab.id === id);
      if (index === -1) return undefined;
      const folded = new Set(groups.filter((g) => g.collapsed).flatMap((g) => g.tabIds));
      const usable = (tab: TabInfo) => tab.id !== id && !folded.has(tab.id);
      for (let i = index + 1; i < tabs.length; i++) if (usable(tabs[i])) return tabs[i].id;
      for (let i = index - 1; i >= 0; i--) if (usable(tabs[i])) return tabs[i].id;
      return undefined;
    },
    [tabs, groups],
  );

  const closeTabOrWindow = useCallback(
    async (id: string) => {
      const closing = tabs.find((tab) => tab.id === id);
      const closingAt = closing ? tabs.indexOf(closing) : -1;
      const { remaining, closingWindow } = await closeTab(id, successorOf(id));
      if (closing && !closing.incognito && !isPendingTabId(closing.id) && /^https?:\/\//i.test(closing.url)) {
        const positions = closedPositionsRef.current;
        positions.push({ url: closing.url, index: closingAt, pinned: pinnedTabIds.has(closing.id) });
        if (positions.length > 25) positions.shift();
      }
      if (remaining > 0 || closingWindow) return;
      void openNewTab();
    },
    [closeTab, openNewTab, successorOf, tabs, pinnedTabIds],
  );

  const reopenLastClosedTab = useCallback(async () => {
    const positions = closedPositionsRef.current;
    const remembered = positions[positions.length - 1];
    const tab = await reopenLastClosedTabRaw();
    if (!tab) return;
    if (remembered && remembered.url === tab.url) {
      positions.pop();
      if (remembered.pinned) {
        togglePinned(tab.id);
        return;
      }
      placementRef.current = { id: tab.id, index: remembered.index };
      setOrder((prev) => {
        if (!prev.includes(tab.id)) return prev;
        const rest = prev.filter((id) => id !== tab.id);
        let pinnedCount = 0;
        while (pinnedCount < rest.length && pinnedTabIds.has(rest[pinnedCount])) pinnedCount += 1;
        const at = Math.min(Math.max(remembered.index, pinnedCount), rest.length);
        return [...rest.slice(0, at), tab.id, ...rest.slice(at)];
      });
    }
  }, [reopenLastClosedTabRaw, togglePinned, pinnedTabIds]);

  const closeTabOrWindowRef = useRef(closeTabOrWindow);
  useEffect(() => {
    closeTabOrWindowRef.current = closeTabOrWindow;
  });
  useEffect(() => {
    const unlisten = listen<{ id: string }>("tab-close-requested", (event) => {
      void closeTabOrWindowRef.current(event.payload.id);
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  const value: TabSystemValue = {
    tabs,
    activeTabId,
    newTab,
    newIncognitoTab,
    openNewTab,
    selectTab,
    closeTab: closeTabOrWindow,
    reopenLastClosedTab,
    reorderTabs,
    getRecentTabIds,
    buildWorkspaceSnapshot,
    groups,
    createGroup,
    addTabToGroup,
    removeTabFromGroup,
    toggleGroupCollapsed,
    renameGroup,
    focusGroup,
    pinnedTabIds,
    togglePinned,
    loadingTabIds,
    suspendedTabIds,
    suspensionDisabledTabIds,
    toggleSuspensionDisabled,
    mutedTabIds,
    toggleMuted,
    audibleTabIds,
    mediaTabIds,
    tabFavicons,
    throttledTabIds,
    releaseThrottle,
    settings,
    patchSettings,
    draggedSource,
    setDraggedSource,
    splitView,
    duplicateTab,
    pendingSession,
    closingTabCount,
    answerClosePrompt,
    restorePendingSession,
    dismissPendingSession,
    pendingHabitSites,
    openHabitSites,
    dismissHabitSites,
  };

  return <TabSystemContext.Provider value={value}>{children}</TabSystemContext.Provider>;
}
