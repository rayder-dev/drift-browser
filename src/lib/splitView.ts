import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { clearSplitPanes, setSplitPanes, Settings, SplitPane, TabInfo } from "./ipcApi";
import { chromeHeightFor, sidebarInsetFor } from "./chromeMetrics";
import { useContentInsets } from "./contentInsets";
import { useResetOnChange } from "../hooks/useResetOnChange";
import { dropOnto, layoutTree, leaf, leaves, removeLeaf, setDividerPosition, type SplitNode, type Zone } from "./splitTree";

export type GridLayout = "1x1" | "split";

export interface FractionalRect {
  leftFrac: number;
  topFrac: number;
  widthFrac: number;
  heightFrac: number;
}

export interface DividerSpec {
  splitIndex: number;
  orientation: "v" | "h";
  rangeStart: number;
  rangeEnd: number;
  min: number;
  max: number;
}

export const PANE_HEADER_PX = 28;

const PANE_GUTTER_PX = 4;

export function contentRectFor(
  rect: FractionalRect,
  contentWidth: number,
  contentHeight: number,
): FractionalRect {
  const gx = contentWidth > 0 ? PANE_GUTTER_PX / contentWidth : 0;
  const gy = contentHeight > 0 ? PANE_GUTTER_PX / contentHeight : 0;
  const top = rect.topFrac + (contentHeight > 0 ? PANE_HEADER_PX / contentHeight : 0) + gy;
  const left = rect.leftFrac + gx;
  const right = rect.leftFrac + rect.widthFrac - gx;
  const bottom = rect.topFrac + rect.heightFrac - gy;
  return {
    leftFrac: left,
    topFrac: top,
    widthFrac: Math.max(right - left, 0),
    heightFrac: Math.max(bottom - top, 0),
  };
}

const settle = (node: SplitNode | null): SplitNode | null => (node && node.kind === "split" ? node : null);

export function useSplitView(tabs: TabInfo[], activeTabId: string | null, settings: Settings) {
  const [root, setRoot] = useState<SplitNode | null>(null);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const isPrivate = useCallback((id: string) => tabsRef.current.find((t) => t.id === id)?.incognito === true, []);
  const frontPrivate = activeTabId !== null && tabs.find((t) => t.id === activeTabId)?.incognito === true;
  const rootRef = useRef(root);
  useEffect(() => {
    rootRef.current = root;
  }, [root]);
  const [windowSize, setWindowSize] = useState({
    width: window.innerWidth,
    height: window.innerHeight,
  });
  useEffect(() => {
    function handleResize() {
      setWindowSize({ width: window.innerWidth, height: window.innerHeight });
    }
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);
  const sidebarInset = sidebarInsetFor(settings);
  const { right: panelInset, left: leftInset, bottom: bottomInset } = useContentInsets();
  const contentWidth = Math.max(windowSize.width - sidebarInset - leftInset - panelInset, 0);
  const contentHeight = Math.max(windowSize.height - chromeHeightFor(settings.tabLayout, {
      showBookmarksBar: settings.showBookmarksBar,
      compactUi: settings.compactUi,
      sidebarCollapsed: settings.sidebarCollapsed,
    }) - bottomInset, 0);

  const layout: GridLayout = root && !frontPrivate ? "split" : "1x1";
  const { panes, dividers } = useMemo(() => layoutTree(root), [root]);
  const paneTabIds = useMemo(() => panes.map((p) => p.tabId), [panes]);
  const paneRects = useMemo<FractionalRect[]>(
    () => panes.map((p) => ({ leftFrac: p.rect.left, topFrac: p.rect.top, widthFrac: p.rect.width, heightFrac: p.rect.height })),
    [panes],
  );
  const dividerSpecs = useMemo<DividerSpec[]>(
    () =>
      dividers.map((d, i) => ({
        splitIndex: i,
        orientation: d.dir,
        rangeStart: d.dir === "v" ? d.span.top : d.span.left,
        rangeEnd: d.dir === "v" ? d.span.top + d.span.height : d.span.left + d.span.width,
        min: d.min,
        max: d.max,
      })),
    [dividers],
  );
  const splits = useMemo(() => dividers.map((d) => d.position), [dividers]);
  const dividersRef = useRef(dividers);
  useEffect(() => {
    dividersRef.current = dividers;
  }, [dividers]);

  const sizeRef = useRef({ width: 0, height: 0 });
  const inFlightRef = useRef(0);
  const aliveRef = useRef(true);
  const lastSentRef = useRef("");
  const settledWaitersRef = useRef<(() => void)[]>([]);
  const queuePanes = useCallback((node: SplitNode | null) => {
    if (!node || !aliveRef.current) return;
    const { width, height } = sizeRef.current;
    const sent: SplitPane[] = layoutTree(node).panes.map((p) => ({
      tabId: p.tabId,
      ...contentRectFor({ leftFrac: p.rect.left, topFrac: p.rect.top, widthFrac: p.rect.width, heightFrac: p.rect.height }, width, height),
    }));
    const json = JSON.stringify(sent);
    if (json === lastSentRef.current) return;
    lastSentRef.current = json;
    inFlightRef.current++;
    void Promise.resolve(setSplitPanes(sent))
      .catch(() => {})
      .finally(() => {
        if (--inFlightRef.current > 0) return;
        const waiters = settledWaitersRef.current;
        settledWaitersRef.current = [];
        waiters.forEach((run) => run());
      });
  }, []);
  const whenSettled = useCallback((run: () => void) => {
    if (inFlightRef.current > 0) settledWaitersRef.current.push(run);
    else run();
  }, []);

  const setSplitValue = useCallback(
    (index: number, value: number) => {
      const divider = dividersRef.current[index];
      if (!divider) return;
      const next = setDividerPosition(rootRef.current, divider.id, value);
      rootRef.current = next;
      queuePanes(next);
      startTransition(() => setRoot(next));
    },
    [queuePanes],
  );

  const dropIntoSplit = useCallback(
    (tabId: string, targetTabId: string, zone: Zone) => {
      if (isPrivate(tabId) || isPrivate(targetTabId)) return;
      setRoot((prev) => {
        const base = prev ?? leaf(targetTabId);
        if (!leaves(base).includes(targetTabId)) return prev;
        return settle(dropOnto(base, tabId, targetTabId, zone));
      });
    },
    [isPrivate],
  );

  const removeFromSplit = useCallback((tabId: string) => {
    setRoot((prev) => settle(removeLeaf(prev, tabId)));
  }, []);

  const splitWith = useCallback(
    (tabId: string) => {
      if (isPrivate(tabId) || (activeTabId && isPrivate(activeTabId))) return;
      setRoot((prev) => {
        const base = prev ?? (activeTabId ? leaf(activeTabId) : null);
        if (!base) return prev;
        const inside = leaves(base);
        if (inside.includes(tabId) && !prev) return prev;
        const target = activeTabId && inside.includes(activeTabId) ? activeTabId : inside[inside.length - 1];
        return settle(dropOnto(base, tabId, target, "right"));
      });
    },
    [activeTabId, isPrivate],
  );

  const exitSplit = useCallback(() => setRoot(null), []);

  const hadSplit = useRef(false);
  useEffect(() => {
    if (root) {
      hadSplit.current = true;
    } else if (hadSplit.current) {
      hadSplit.current = false;
      void clearSplitPanes();
    }
  }, [root]);

  sizeRef.current = { width: contentWidth, height: contentHeight };
  useEffect(() => {
    if (!root || frontPrivate) lastSentRef.current = "";
    if (frontPrivate) {
      if (root) void clearSplitPanes();
      return;
    }
    queuePanes(root);
  }, [root, contentWidth, contentHeight, queuePanes, frontPrivate]);
  useEffect(() => {
    lastSentRef.current = "";
    if (frontPrivate) {
      if (rootRef.current) void clearSplitPanes();
      return;
    }
    queuePanes(rootRef.current);
  }, [activeTabId, queuePanes, frontPrivate]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useResetOnChange(tabs.map((t) => t.id).join(","), () => {
    const open = new Set(tabs.map((t) => t.id));
    setRoot((prev) => {
      if (!prev) return prev;
      let next: SplitNode | null = prev;
      for (const id of leaves(prev)) if (!open.has(id)) next = removeLeaf(next, id);
      return next === prev ? prev : settle(next);
    });
  });

  const [lastActiveId, setLastActiveId] = useState(activeTabId);
  if (lastActiveId !== activeTabId) {
    setLastActiveId(activeTabId);
    if (root && activeTabId && !frontPrivate && !leaves(root).includes(activeTabId)) {
      const inside = leaves(root);
      const target = lastActiveId && inside.includes(lastActiveId) ? lastActiveId : inside[0];
      setRoot(dropOnto(root, activeTabId, target, "center"));
    }
  }

  const toggleSplit = useCallback(() => {
    if (rootRef.current) {
      setRoot(null);
      return;
    }
    const other = tabs.find((t) => t.id !== activeTabId && !t.incognito);
    if (other) splitWith(other.id);
  }, [tabs, activeTabId, splitWith]);

  return {
    layout,
    paneTabIds,
    paneRects,
    dividers: dividerSpecs,
    splits,
    dropIntoSplit,
    removeFromSplit,
    splitWith,
    exitSplit,
    toggleSplit,
    setSplitValue,
    whenSettled,
  };
}
