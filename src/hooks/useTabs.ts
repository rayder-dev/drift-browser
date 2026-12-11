import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "../lib/events";
import {
  closeTab as apiCloseTab,
  createSuspendedTab,
  createTab,
  NEW_TAB_URL,
  reopenClosedTab as apiReopenClosedTab,
  switchTab,
  TabInfo,
} from "../lib/ipcApi";
import {
  adoptCreatedTab,
  isPendingTabId,
  makePendingTab,
  settlePendingTab,
} from "../lib/pendingTabs";
import { reportFailure } from "../lib/notice";
import { playSound } from "../lib/uiSounds";

interface TabUpdatedPayload {
  id: string;
  url: string;
  title?: string;
}

export function useTabs() {
  const [tabs, setTabs] = useState<TabInfo[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);

  const recentRef = useRef<string[]>([]);
  const activeIdRef = useRef<string | null>(null);
  const tabsRef = useRef<TabInfo[]>([]);
  const cancelledPendingRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);

  const activate = useCallback((id: string | null) => {
    activeIdRef.current = id;
    if (id) recentRef.current = [id, ...recentRef.current.filter((x) => x !== id)];
    setActiveTabId(id);
  }, []);

  const forget = useCallback((id: string) => {
    recentRef.current = recentRef.current.filter((x) => x !== id);
  }, []);

  const getRecentTabIds = useCallback(() => recentRef.current, []);

  const adoptWindowTabs = useCallback(
    (list: TabInfo[], active: string | null) => {
      setTabs((prev) => [...prev, ...list.filter((tab) => !prev.some((p) => p.id === tab.id))]);
      if (active) activate(active);
    },
    [activate],
  );

  useEffect(() => {
    const unlisten = listen<{ id: string; next: string | null }>("tab-detached", (event) => {
      const { id, next } = event.payload;
      setTabs((prev) => prev.filter((t) => t.id !== id));
      forget(id);
      if (activeIdRef.current === id) activate(next ?? null);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [activate, forget]);

  useEffect(() => {
    const unlisten = listen<TabInfo & { background?: boolean }>("tab-created", (event) => {
      const { background, ...tab } = event.payload;
      setTabs((prev) => adoptCreatedTab(prev, tab));
      if (!background) activate(tab.id);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [activate]);

  useEffect(() => {
    const unlisten = listen<TabUpdatedPayload>("tab-updated", (event) => {
      const { id, url, title } = event.payload;
      setTabs((prev) => {
        const existing = prev.find((t) => t.id === id);
        if (!existing) return prev;
        const nextTitle = title ?? existing.title;
        if (existing.url === url && existing.title === nextTitle) return prev;
        return prev.map((t) => (t.id === id ? { ...t, url, title: nextTitle } : t));
      });
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  const openNewTabInner = useCallback(
    async (url?: string, incognitoAsked?: boolean, background?: boolean, forceNew?: boolean) => {
      const fromPrivateTab = tabsRef.current.some((t) => t.id === activeIdRef.current && t.incognito);
      const blank = !url || url === NEW_TAB_URL;
      const incognito = incognitoAsked ?? (fromPrivateTab && blank ? true : undefined);
      if (url?.startsWith("browser://") && !incognito && !forceNew) {
        const existing = tabsRef.current.find((t) => t.url === url && !t.incognito && !isPendingTabId(t.id));
        if (existing) {
          await switchTab(existing.id);
          activate(existing.id);
          return existing;
        }
      }
      if (blank && !background) {
        const tab = await createTab(url, incognito, background).catch((e: unknown) => {
          reportFailure(e);
          throw e;
        });
        setTabs((prev) => (prev.some((t) => t.id === tab.id) ? prev : [...prev, tab]));
        activate(tab.id);
        playSound("open");
        return tab;
      }
      const placeholder = makePendingTab(url, incognito ?? false);
      setTabs((prev) => [...prev, placeholder]);
      if (!background) await new Promise((resolve) => setTimeout(resolve, 170));
      let tab: TabInfo;
      try {
        tab = await createTab(url, incognito, background);
      } catch (e) {
        setTabs((prev) => prev.filter((t) => t.id !== placeholder.id));
        reportFailure(e);
        throw e;
      }
      if (cancelledPendingRef.current.delete(placeholder.id)) {
        await apiCloseTab(tab.id).catch(() => {});
        setTabs((prev) => prev.filter((t) => t.id !== tab.id));
        forget(tab.id);
        if (activeIdRef.current === tab.id) {
          const left = tabsRef.current.filter((t) => t.id !== tab.id && !isPendingTabId(t.id));
          activate(left.length > 0 ? left[left.length - 1].id : null);
        }
        return tab;
      }
      setTabs((prev) => settlePendingTab(prev, placeholder.id, tab));
      if (!background) activate(tab.id);
      playSound("open");
      return tab;
    },
    [activate, forget],
  );

  const openingRef = useRef<Map<string, Promise<TabInfo>>>(new Map());
  const openNewTab = useCallback(
    (url?: string, incognitoAsked?: boolean, background?: boolean, forceNew?: boolean): Promise<TabInfo> => {
      const key = url?.startsWith("browser://") && !incognitoAsked && !forceNew ? url : null;
      if (key) {
        const running = openingRef.current.get(key);
        if (running) return running;
      }
      const run = openNewTabInner(url, incognitoAsked, background, forceNew);
      if (key) {
        openingRef.current.set(key, run);
        const done = () => {
          if (openingRef.current.get(key) === run) openingRef.current.delete(key);
        };
        run.then(done, done);
      }
      return run;
    },
    [openNewTabInner],
  );

  const openRestoredTab = useCallback(async (url: string, title: string, incognito: boolean) => {
    const tab = await createSuspendedTab(url, title, incognito);
    setTabs((prev) => (prev.some((t) => t.id === tab.id) ? prev : [...prev, tab]));
    return tab;
  }, []);

  const reopenLastClosedTab = useCallback(async () => {
    const tab = await apiReopenClosedTab();
    if (!tab) return null;
    setTabs((prev) => (prev.some((t) => t.id === tab.id) ? prev : [...prev, tab]));
    activate(tab.id);
    return tab;
  }, [activate]);

  const newTab = useCallback(
    (background?: boolean, incognito?: boolean) => openNewTab(undefined, incognito, background),
    [openNewTab],
  );
  const newIncognitoTab = useCallback(() => openNewTab(undefined, true), [openNewTab]);

  const selectTab = useCallback(
    async (id: string) => {
      if (isPendingTabId(id)) return;
      const previous = activeIdRef.current;
      activate(id);
      try {
        await switchTab(id);
      } catch (e) {
        if (activeIdRef.current === id) activate(previous);
        throw e;
      }
    },
    [activate],
  );

  const closeTab = useCallback(
    async (id: string, next?: string) => {
      if (isPendingTabId(id)) {
        cancelledPendingRef.current.add(id);
        setTabs((prev) => prev.filter((t) => t.id !== id));
        return { remaining: Math.max(tabsRef.current.length - 1, 1), closingWindow: false };
      }
      const { next: nextActive, remaining, closingWindow } = await apiCloseTab(id, next);
      setTabs((prev) => prev.filter((t) => t.id !== id));
      forget(id);
      playSound("close");
      if (activeIdRef.current === id) activate(nextActive ? nextActive.id : null);
      return { remaining, closingWindow };
    },
    [activate, forget],
  );

  return {
    tabs,
    activeTabId,
    newTab,
    newIncognitoTab,
    openNewTab,
    openRestoredTab,
    selectTab,
    closeTab,
    reopenLastClosedTab,
    getRecentTabIds,
    adoptWindowTabs,
  };
}
