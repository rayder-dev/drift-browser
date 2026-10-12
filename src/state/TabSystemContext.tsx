import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "../lib/events";
import { getCurrentWindow } from "@tauri-apps/api/window";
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
} from "../lib/tauriApi";
import { evictClosedTabs } from "../lib/thumbnailService";
import { useTabs } from "../hooks/useTabs";
import { useSettings } from "../hooks/useSettings";
import { useForceDarkSchedule } from "../hooks/useForceDarkSchedule";
import { Settings, SettingsPatch } from "../lib/tauriApi";
import { useSplitView } from "../lib/splitView";
import { resolveInputToUrl } from "../lib/urlInput";
import { GROUP_COLORS } from "../lib/tabGroups";
import {
  computeHabitualSites,
  habitSuggestionShownToday,
  HabitSite,
  markHabitSuggestionShown,
} from "../lib/habitMemory";
// The context object and the hook that reads it live next door — see that
// file for why they are not in here.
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

// Fixed (not random-UUID) id for the auto-managed group split-view panes get
// bundled into — see the effect below — so it can be found and replaced
// atomically instead of accumulating duplicates.
const SPLIT_GROUP_ID = "split-view";

export interface DraggedPaneSource {
  tabId: string;
  /** Which pane the drag started on, if it started on a pane's own header
   * (SplitPaneHeader.tsx) rather than the tab bar — lets the drop target
   * swap the two panes' tabs instead of just displacing one. */
  fromPaneIndex: number | null;
}

export interface TabSystemValue {
  tabs: TabInfo[];
  activeTabId: string | null;
  /** A blank tab. `incognito` is the strip's own answer for its `+` button
   * (private when the tab in front of it is); left out, a blank tab follows
   * the active tab. */
  newTab: (incognito?: boolean) => Promise<TabInfo>;
  newIncognitoTab: () => Promise<TabInfo>;
  /** `forceNew` opens one of the browser's own pages again even when it is
   * already open — see `openNewTab` in useTabs.ts. */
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
  /** Tab ids, most recently active first — drives Ctrl+Tab in
   * most-recently-used order (`Settings::ctrl_tab_recent_order`). A function
   * rather than a value so it stays identity-stable: this changes on every
   * tab switch and nothing should re-render for it. */
  getRecentTabIds: () => string[];
  /** The open tabs as a restorable snapshot — the one the session save
   * writes. Excludes incognito and blank New Tab pages. */
  buildWorkspaceSnapshot: () => {
    tabs: WorkspaceTab[];
    groups: WorkspaceGroupData[];
  };
  groups: TabGroup[];
  /** Returns the new group's id — lets a caller immediately act on it (e.g.
   * ContextsLauncher's "create from preset" focusing the group it just made)
   * without needing a separate lookup. */
  createGroup: (tabIds: string[], name?: string, color?: string) => string;
  addTabToGroup: (tabId: string, groupId: string) => void;
  removeTabFromGroup: (tabId: string) => void;
  toggleGroupCollapsed: (groupId: string) => void;
  renameGroup: (groupId: string, name: string) => void;
  /** Collapses every other group and expands `groupId` — a one-click
   * "switch to this context" instead of manually toggling each group's
   * collapse state. Also switches the active tab to the group's first tab
   * when the current one isn't already a member, so "focus Work" actually
   * lands you looking at a Work tab. See ContextsLauncher/ContextsPanel. */
  focusGroup: (groupId: string) => void;
  pinnedTabIds: ReadonlySet<string>;
  togglePinned: (tabId: string) => void;
  loadingTabIds: ReadonlySet<string>;
  /** Tabs whose content webview has been torn down to free memory — see
   * src-tauri/src/commands/tabs.rs's suspend_tab_impl. `selectTab` resumes
   * them transparently; this only drives the dimmed "suspended" indicator. */
  suspendedTabIds: ReadonlySet<string>;
  /** Per-tab "never auto-suspend this tab" opt-out. */
  suspensionDisabledTabIds: ReadonlySet<string>;
  toggleSuspensionDisabled: (tabId: string) => void;
  /** Tabs muted at the WebView2 level (see commands/media.rs's `set_tab_muted`). */
  mutedTabIds: ReadonlySet<string>;
  toggleMuted: (tabId: string) => void;
  /** Tabs with a currently-playing, unmuted `<video>`/`<audio>` element —
   * mirrors the backend's suspension-eligibility signal (see
   * commands/suspension.rs's `report_tab_audio`) so the tab strip can show a
   * speaker icon the same way the idle sweep already avoids these tabs. */
  audibleTabIds: ReadonlySet<string>;
  /** Tabs the CPU/RAM budgets are currently holding below full speed, to
   * the level they are held at (1 or 2) — see src-tauri/src/throttle. Empty
   * in the ordinary case where nothing is over its budget. */
  throttledTabIds: ReadonlyMap<string, number>;
  /** Hands one tab its timers back now. Not sticky: the next sweep may
   * throttle it again if it is still over budget — a "never" rule in
   * Settings is how to say it permanently. */
  releaseThrottle: (tabId: string) => void;
  /** Tabs that have played sound at some point in their current document —
   * `audibleTabIds` plus whatever has since been paused. This is what the
   * media panel lists and what decides whether the toolbar shows its button
   * at all; see commands/media.rs's `list_audible_tabs`. */
  mediaTabIds: ReadonlySet<string>;
  /** The icon each tab's page declared, by tab id — see `tab-favicon`. */
  tabFavicons: ReadonlyMap<string, string>;
  settings: Settings;
  patchSettings: (patch: SettingsPatch) => void;
  /** The tab currently being HTML5-dragged (from either the tab bar or
   * another pane's header), if any — set by TabCard's/SplitPaneHeader's
   * onDragStart/onDragEnd, read by App.tsx's split-view pane drop targets.
   * Lives here (not local state in either) because the tab bar and the
   * split-view content area are siblings, not parent/child. */
  draggedSource: DraggedPaneSource | null;
  setDraggedSource: (source: DraggedPaneSource | null) => void;
  splitView: ReturnType<typeof useSplitView>;
  /** Opens a second tab at the same URL as `tabId`, inheriting its
   * incognito flag so the copy keeps the original's storage isolation. */
  duplicateTab: (tabId: string) => Promise<void>;
  /** The previous run's tabs, offered at startup and awaiting an answer —
   * `null` when there's nothing to offer or it's already been answered. */
  pendingSession: Session | null;
  /** How many tabs the pending "really close this window?" question is
   * about, or null when nothing is being asked — see CloseWindowPrompt. */
  closingTabCount: number | null;
  /** Answers that question. `true` closes the window, `false` leaves it. */
  answerClosePrompt: (confirmed: boolean) => void;
  restorePendingSession: () => Promise<void>;
  dismissPendingSession: () => void;
  /** Sites `lib/habitMemory.ts` found a repeated around-this-time-of-day
   * pattern for, offered at startup — `null` when there's nothing to offer,
   * it's off in settings, already answered today, or a session-restore
   * offer took its place this launch (see the bootstrap effect for why the
   * two don't stack). */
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

  // `Settings::focus_new_blank_tab`, applied here rather than at each of the
  // half-dozen callers (Ctrl+T, the strip's `+`, the command palette, the
  // context menu) so none of them can quietly disagree about it. Off by
  // default: the tab is made and the page being read stays on screen.
  const newTab = useCallback(
    (incognito?: boolean) => newTabRaw(!settings.focusNewBlankTab, incognito),
    [newTabRaw, settings.focusNewBlankTab],
  );
  // Drives page dark mode off the clock when asked to — mounted here, and
  // only here, because two documents writing one setting makes it flicker.
  useForceDarkSchedule(settings, patchSettings);
  const [order, setOrder] = useState<string[]>([]);
  const [groups, setGroups] = useState<TabGroup[]>([]);
  // Groups used to be pure client state, lost on every reload — now
  // persisted via tab_groups.json (src-tauri/src/tab_groups/storage.rs).
  // `groupsLoaded` gates both the "prune groups against open tabs" effect
  // below and the save effect, so the just-loaded set doesn't get wiped by
  // running against an empty `rawTabs` before the real tab list has
  // finished loading, and so a load-in-progress can't be raced by an
  // initial empty-array save clobbering the file on disk.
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
  const [draggedSource, setDraggedSource] = useState<DraggedPaneSource | null>(null);
  // The previous run's tabs, waiting on the user's answer at startup. Null
  // once answered (either way) or when there was nothing to offer.
  const [pendingSession, setPendingSession] = useState<Session | null>(null);
  // The close confirmation is asked in the app's own dialog rather than the
  // system's (it used to be `confirm_close_tabs`, a native message box).
  // That dialog lives in the React tree, so the close handler — which is a
  // plain async callback registered once, outside React — waits on a
  // promise this resolver completes when a button is clicked.
  const [closingTabCount, setClosingTabCount] = useState<number | null>(null);
  const closeAnswerRef = useRef<((confirmed: boolean) => void) | null>(null);

  const answerClosePrompt = useCallback((confirmed: boolean) => {
    setClosingTabCount(null);
    const answer = closeAnswerRef.current;
    closeAnswerRef.current = null;
    answer?.(confirmed);
  }, []);

  const askBeforeClosing = useCallback((count: number) => {
    // A second close request while the question is already up is answered
    // by the dialog already on screen, not by a second one.
    if (closeAnswerRef.current) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      closeAnswerRef.current = resolve;
      setClosingTabCount(count);
    });
  }, []);
  // Mirrors `pendingSession` so `restorePendingSession` can read it without
  // taking a dependency that would change its identity on every answer.
  const pendingSessionRef = useRef<Session | null>(null);
  // Kept up to date after each render rather than during one: it is only ever
  // read from `restorePendingSession`, which runs when somebody presses a
  // button, and a ref written mid-render makes the component's output depend
  // on when it happened to run.
  useEffect(() => {
    pendingSessionRef.current = pendingSession;
  });
  // The blank tab opened at startup so the window is never empty behind the
  // prompt; closed again if the session is actually restored.
  const placeholderTabIdRef = useRef<string | null>(null);
  // This launch's habit suggestion, if any — see the bootstrap effect below.
  const [pendingHabitSites, setPendingHabitSites] = useState<HabitSite[] | null>(null);
  const splitView = useSplitView(rawTabs, activeTabId, settings);

  useEffect(() => {
    void listTabGroups().then((loaded) => {
      setGroups(loaded);
      setGroupsLoaded(true);
    });
  }, []);

  useEffect(() => {
    if (!groupsLoaded) return;
    void saveTabGroups(groups);
  }, [groups, groupsLoaded]);

  // Mute changes made anywhere — the media panel included — reported back by
  // `set_tab_muted`, so the strip's badge follows.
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

  // Reported by WebView2's FaviconChanged (commands/tabs.rs); an empty url
  // means the page declares none.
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
      // Sticky within a document, so a paused tab stays on the media
      // panel and can be started again from there. `everPlayed: false`
      // only ever arrives from the navigation reset in commands/tabs.rs
      // (a page that has played reports it as true from then on), and is
      // what takes a tab off the panel when it leaves that page.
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
    // Asked for once as well as listened to: the sweep only emits on a
    // change, so a window opened while a tab was already throttled would
    // otherwise show nothing until that tab's level happened to move.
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
    // Cleared here rather than waiting for the event the command triggers,
    // so the badge goes the moment it is clicked.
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

  // Which tab each tab was opened from, for `open_new_tab_next_to_current`.
  // Written in the effect below, before the order update, so the updater
  // itself only reads it and stays a pure function of `prev`.
  const openerRef = useRef(new Map<string, string>());
  // Where each closed tab stood in the strip, most recent last, so Ctrl+Shift+T
  // puts it back there — it used to reappear at the far end. Matched to what
  // Rust reopens by URL (Rust keeps the closed tabs; incognito ones it never
  // keeps, so neither does this).
  const closedPositionsRef = useRef<{ url: string; index: number }[]>([]);
  // A reopened tab waiting to be placed by the order effect below.
  const placementRef = useRef<{ id: string; index: number } | null>(null);
  const orderRef = useRef<string[]>([]);
  useEffect(() => {
    orderRef.current = order;
  }, [order]);

  // Keep a locally-ordered id list in sync with the live tab set: preserve
  // relative order for tabs still open (so drag-reorder sticks), append new
  // tabs at the end, drop closed ones.
  //
  // This one stays an effect, and the rule is silenced rather than obeyed.
  // Adjusting state during render — what the rule asks for, and what the rest
  // of this file now does — is only allowed for state; this block also calls
  // `evictClosedTabs`, which throws away cached previews and memory figures
  // for tabs that are gone. That is a side effect on a store outside React,
  // and a render that performs one is a render that cannot safely be
  // discarded or replayed, which React reserves the right to do.
  useEffect(() => {
    const rawIds = rawTabs.map((t) => t.id);
    const rawSet = new Set(rawIds);
    const known = new Set(orderRef.current);
    const newIds = rawIds.filter((id) => !known.has(id));
    // The anchor is the tab the new ones were opened from: the most recent
    // entry that isn't itself one of the new tabs. Skipping the new ones is
    // what makes this work for both a foreground tab (already at the head of
    // the recency list by now) and a background one opened from a link.
    const newSet = new Set(newIds);
    const anchor = getRecentTabIds().find((id) => rawSet.has(id) && !newSet.has(id));
    const openers = openerRef.current;
    for (const id of openers.keys()) if (!rawSet.has(id)) openers.delete(id);
    if (anchor) for (const id of newIds) if (!openers.has(id)) openers.set(id, anchor);

    setOrder((prev) => {
      const prevSet = new Set(prev);
      const kept = prev.filter((id) => rawSet.has(id));
      const added = rawIds.filter((id) => !prevSet.has(id));
      // Returning a fresh array unconditionally would change `order`'s
      // identity on every `rawTabs` change — and `rawTabs` gets a new array
      // on every navigation (see useTabs' "tab-updated" handler) — which
      // recomputes the `tabs` memo and re-renders every consumer for nothing.
      if (kept.length === prev.length && added.length === 0) return prev;

      const placement = placementRef.current;
      if (placement && added.includes(placement.id)) {
        const rest = added.filter((id) => id !== placement.id);
        const at = Math.min(placement.index, kept.length);
        return [...kept.slice(0, at), placement.id, ...kept.slice(at), ...rest];
      }

      // Vertical tabs: a new tab goes to the top of the list, right under the
      // "New tab" button (below any pinned tabs), and the older ones sink. Only
      // for a single tab: a restored session opens many at once and keeps its
      // own order.
      if (settings.tabLayout === "vertical" && added.length === 1) {
        let at = 0;
        while (at < kept.length && pinnedTabIds.has(kept[at])) at += 1;
        return [...kept.slice(0, at), added[0], ...kept.slice(at)];
      }

      // `Settings::open_new_tab_next_to_current` — put the new tabs right
      // after the tab they were opened from instead of at the far end of the
      // strip. After that tab *and after the ones already opened from it*:
      // inserting each one directly behind the anchor laid a run of links
      // (or a restored session) out in reverse.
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
        // Same identity concern as `order` above, but with a much worse
        // consequence: any new `groups` array triggers the persist effect,
        // so unconditionally rebuilding here wrote tab_groups.json (and paid
        // an IPC round trip) on *every page navigation* — even with no
        // groups at all, since `[].map().filter()` is still a new `[]`.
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

  // Tabs currently occupying a split-view pane get bundled into a dedicated,
  // auto-managed group — reusing the existing tab-group machinery (colored
  // header chip + ring, see HorizontalTabBar.tsx) gets "mark them so it's
  // visible" for free. Also moves them adjacent to each other in the strip
  // (only when the *set* changes, not on every reorder) so they read as one
  // visually separated cluster rather than being scattered among unrelated
  // tabs.
  useEffect(() => {
    const activeIds = splitView.paneTabIds.filter((id): id is string => id !== null);
    if (activeIds.length < 2) {
      // `prev` when there's nothing to remove: `filter` always allocates, and
      // a new `groups` array re-triggers the persist effect (see the prune
      // effect above for the same trap).
      //
      // An effect rather than an adjustment during render, for the same
      // reason as the prune above: the group written here is persisted by
      // another effect watching `groups`, and doing this mid-render would
      // start that write from inside a render pass React may still throw
      // away.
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
      return [...activeIds, ...rest];
    });
  }, [splitView.paneTabIds]);

  const reorderTabs = useCallback((orderedIds: string[]) => {
    setOrder(orderedIds);
  }, []);

  const createGroup = useCallback((tabIds: string[], name = t("New group"), color?: string) => {
    const id = crypto.randomUUID();
    setGroups((prev) => {
      const resolvedColor = color ?? GROUP_COLORS[prev.length % GROUP_COLORS.length];
      return [...prev, { id, name, color: resolvedColor, collapsed: false, tabIds }];
    });
    // Returned (existing callers just ignore it) so ContextsLauncher's
    // "create from preset" flow can immediately focusGroup() the id it
    // just made — createGroup mints it internally, so there's no other
    // way for a caller to learn it.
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

  // A collapsed group hides its tabs from the strip -- including, before
  // this, the tab on screen, which left a page showing with no tab anywhere
  // to say which it was. As in Chrome: collapsing the group of the tab in
  // front moves to the nearest tab outside it first, and a group that holds
  // every tab there is stays open, having nothing to move to.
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

  // And the other way in: reaching a tab inside a collapsed group (Ctrl+Tab,
  // the command palette, a link opened into it) opens the group.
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
      // The auto-managed split-view group is left alone — collapsing it
      // would hide the very tabs currently filling the split panes.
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

  // Reconstructs pinned state and tab groups after opening a saved set of
  // tabs (last-session bootstrap) — `opened[i]` is the freshly created tab
  // for `savedTabs[i]`, matched positionally since the sequential openNewTab
  // loop creates exactly one tab per saved entry, in order. Saved group ids only need to survive
  // long enough to bucket tabs by which saved group they belonged to; the
  // groups created here get fresh client-side ids like any other group.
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

  // Builds the WorkspaceTab/WorkspaceGroupData snapshot Rust stores for the
  // auto-save-on-close session snapshot below. Excludes the auto-managed
  // split-view group, which is derived from splitView state and would just
  // be wrong (or empty) the next time it's restored.
  //
  // Incognito tabs are left out entirely. A WorkspaceTab has no incognito
  // flag, so saving them wrote incognito URLs into session.json on disk and
  // then reopened them next launch as *normal* tabs — in the persistent
  // profile, writing history and sharing cookies. Nothing else in the app
  // persists anything about an incognito tab (no history, no downloads
  // entry, never added to the reopen-closed stack), and this is the one
  // place that fell out of line. Blank New Tab pages are dropped too: they
  // carry no state worth restoring, and restoring them added an empty tab
  // per placeholder to the recovered window.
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
    // Only groups that still have at least one saved tab pointing at them —
    // a group whose every member was an incognito or blank tab has nothing
    // to reconstruct on the other side.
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

  // How long the session snapshot waits after the last change before it is
  // written. Long enough that a burst — restoring a window, closing ten tabs,
  // a page redirecting twice — costs one write rather than ten; short enough
  // that what is lost to a crash is a few seconds of browsing.
  const SESSION_SAVE_DEBOUNCE_MS = 4000;
  // The longest the debounce may keep postponing a save. A tab whose title
  // changes every few seconds (a timer, a chat's unread count, a player) would
  // otherwise restart the wait forever and the session would never be written.
  const SESSION_SAVE_MAX_WAIT_MS = 30_000;

  // Persist the session while the browser is running, not only as it closes.
  //
  // `saveSession` used to be called from exactly one place: the window's
  // close handler. Everything about the session was therefore lost to
  // anything that was not an orderly shutdown — a crash, Task Manager, a
  // power cut, a Windows restart — and "restore last session" would come
  // back with whatever state the last clean close happened to leave, which
  // could be days stale or absent entirely. That is precisely the case
  // session restore exists for, and it was the one case it did not cover.
  //
  // The write itself is cheap on the Rust side: `atomic_file::Persister`
  // coalesces repeated writes to one path into a single disk write of the
  // newest value, so the debounce here is about not doing pointless work
  // rather than about protecting the disk.
  const lastSavedRef = useRef<string>("");
  // When the last write went out (or the provider mounted), for the max wait.
  const lastSavedAtRef = useRef<number>(0);
  // Whether a real (savable) page has been open at any point in this run.
  const sawRealTabsRef = useRef(false);
  useEffect(() => {
    const snapshot = buildWorkspaceSnapshot();
    // Nothing is written over the last session while it is still on offer.
    // At launch the window holds one blank New Tab, which is not saved, so
    // this wrote an empty session four seconds in -- and anyone who closed
    // the browser (or had it crash) before answering "Restore N tabs?" came
    // back to nothing to restore.
    if (snapshot.tabs.length > 0) sawRealTabsRef.current = true;
    // The same holds when restoring is not on offer at all (start page set to
    // New Tab): the lone blank tab at launch is not saved, so the empty
    // snapshot replaced the last session four seconds in, and switching
    // "restore" on later found nothing. An empty snapshot is only written
    // once this run has actually had a real page open (closing them all is
    // a state worth saving).
    if (!sawRealTabsRef.current) return;
    if (pendingSession && snapshot.tabs.length === 0) return;
    // Serialised and compared so that re-renders which do not change what
    // would be written (a title flicker on a tab that is not persistable,
    // a hover state) do not reset the timer and starve the save.
    const serialised = JSON.stringify(snapshot);
    if (serialised === lastSavedRef.current) return;

    // The first pass only starts the clock.
    if (lastSavedAtRef.current === 0) lastSavedAtRef.current = Date.now();
    const overdue = Date.now() - lastSavedAtRef.current >= SESSION_SAVE_MAX_WAIT_MS;
    const timer = window.setTimeout(() => {
      lastSavedRef.current = serialised;
      lastSavedAtRef.current = Date.now();
      void saveSession(snapshot.tabs, snapshot.groups).catch((e) => {
        // Not surfaced to the user: a failed autosave is not something they
        // asked for or can act on, and the close-time save will try again.
        console.error("[session] periodic save failed", e);
      });
    }, overdue ? 0 : SESSION_SAVE_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [buildWorkspaceSnapshot, pendingSession]);

  // What a plugin with the `tabs_snapshot` and `tabs_close` permissions sees
  // and does of this window. Rust cannot see pinned tabs or groups, so it asks
  // this window (`ask_chrome` in commands/plugins.rs) and checks the answer
  // again on its side.
  //
  // No private tabs (what a plugin is given, it may write to disk), no
  // browser pages, and pinned tabs stay put.
  //
  // Kept in a ref so the two listeners below are subscribed once and always
  // see the current tabs.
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
        // A blank tab first when this would empty the window: closing the last
        // tab tears the window down.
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

  // Last line of defence against a chrome with nothing behind it.
  //
  // Every toolbar control is either `disabled` while `activeTabId` is null or
  // acts on a tab that is not there, so a window that ends up with zero tabs
  // is a window where nothing works and nothing explains why. The bootstrap
  // retries its own first tab, but this covers the paths it cannot see — a
  // restore that opened nothing, a sweep whose blank tab failed, a close that
  // raced something else.
  //
  // Deliberately not a `closeTab` guard: closing the last tab *should* close
  // the window (see `close_tab` in commands/tabs.rs), and this must not
  // resurrect a tab into a window on its way out. It only fires once the
  // bootstrap has run and the window is still standing.
  const [bootstrapDone, setBootstrapDone] = useState(false);
  useEffect(() => {
    if (!bootstrapDone || rawTabs.length > 0) return;
    // Delayed rather than immediate, and the delay is the check: this effect
    // re-runs the moment a tab appears, and its cleanup cancels the timer. So
    // reaching the callback means the list has been empty for the whole
    // window — not merely empty for the instant between a close and the tab
    // that replaces it, and not the brief emptiness of a window on its way
    // down.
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
      // The copy inherits the source's incognito flag. An incognito tab
      // duplicated into a normal one would silently move the page into the
      // persistent profile, writing history and cookies the user expected
      // not to be kept.
      // `forceNew`: `openNewTab` otherwise answers a `browser://` URL by
      // switching to the tab already showing it -- here, the tab being
      // duplicated -- so duplicating a New Tab did nothing at all.
      await openNewTab(tab.url, tab.incognito, false, true);
    },
    [tabs, openNewTab],
  );

  // Restores the last auto-saved session on launch if the setting is on —
  // reads settings directly via getSettings() rather than waiting on
  // useSettings()'s hook state, which starts at FALLBACK_SETTINGS and only
  // resolves to the real value a tick later; this only needs to run once,
  // before the very first tab opens. Guarded against StrictMode's dev-mode
  // double-invocation the same way useTabs used to guard its own initial
  // tab creation.
  // Opening the first tab, retried rather than given up on.
  //
  // This used to be a bare `openNewTab(url).catch(() => null)`, and the
  // `catch` was the whole bug: `create_tab` builds a WebView2 child, which
  // can fail transiently while the runtime is still coming up during launch.
  // When it did, the failure was swallowed and the window was left with no
  // tabs at all — and since every toolbar control either is `disabled` on a
  // null `activeTabId` or acts on a tab that isn't there, the entire chrome
  // went dead with nothing on screen to say why. The only way out was Task
  // Manager.
  //
  // Three attempts a quarter-second apart: the failure is a startup race, so
  // the retry only has to outlast the moment the runtime needs, and a second
  // attempt almost always lands. Failing all three is reported rather than
  // hidden.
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
      // A window opened by dragging a tab out of another: its tabs are
      // already there, moved by Rust. The startup pages, the saved session
      // and the link this launch was for all belong to the first window.
      if (!isMainWindow()) {
        const own = await listWindowTabs().catch(() => null);
        if (own && own.tabs.length > 0) adoptWindowTabs(own.tabs, own.active);
        else await openStartupTab(own?.startUrl ?? undefined);
        setBootstrapDone(true);
        return;
      }
      const startupSettings = await getSettings().catch(() => null);
      let sessionOffered = false;
      if (startupSettings?.restoreLastSessionOnLaunch) {
        const session = await getLastSession().catch(() => null);
        const realTabs = session?.tabs.filter((t) => t.url !== NEW_TAB_URL) ?? [];
        if (session && realTabs.length > 0) {
          // The session is *offered*, not applied by default: restoring
          // outright meant a relaunch silently reopened everything with no
          // way to say no, and no way back once it had happened. The tabs
          // are held here until the user answers the prompt
          // (SessionRestorePrompt.tsx) — unless they've explicitly asked for
          // it to happen without the question
          // (`Settings::restore_session_without_asking`), in which case the
          // prompt is exactly the friction they turned off.
          setPendingSession(session);
          sessionOffered = true;
        }
      }
      // A tab opens either way, so the window is never empty while the
      // prompt is up and declining leaves a normal fresh start. Its id is
      // kept so restoring can clean it up.
      //
      // It lands on the configured homepage (Settings.homepage), which is
      // half of what that setting promises — the Home button was honouring
      // it, startup never did. Resolved through `resolveInputToUrl` rather
      // than passed straight to `create_tab`: a homepage is typed by hand
      // and usually scheme-less ("wikipedia.org"), which `Url::parse` on the
      // Rust side rejects outright — that failed the whole call and left the
      // window with no tab at all.
      //
      // Skipped while a session-restore prompt is up: that tab is closed
      // again the moment the session is restored, so loading a real page
      // into it only costs a wasted fetch and a stray history entry.
      //
      // `startupMode` decides what it shows (see Settings::startup_mode):
      // the homepage, a list of pages, or the New Tab page. Each is resolved
      // through `resolveInputToUrl` because these are typed by hand and are
      // usually scheme-less ("wikipedia.org"), which `create_tab` rejects.
      const resolve = (input: string) =>
        resolveInputToUrl(
          input,
          startupSettings?.searchEngine ?? "google",
          startupSettings?.customSearchUrl ?? "",
          // Without this a startup page that isn't a URL resolves on Google
          // rather than on the engine the person actually chose — their own
          // engines are matched by keyword, and an id this doesn't
          // recognise falls back. Same reason the address bar carries them.
          startupSettings?.customEngines,
        );
      const mode = startupSettings?.startupMode ?? "new-tab";
      const pages = (startupSettings?.startupPages ?? []).filter((p) => p.trim().length > 0);
      const homepage = startupSettings?.homepage;

      // A link handed over by the OS outranks every startup setting: the
      // person clicked that link somewhere else and is waiting to see it,
      // not the homepage. Taken even when a session is being offered — the
      // restore prompt is still shown, and the link is what the one tab
      // behind it holds instead of a blank page.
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
      // Arms the safety net below. State rather than the ref this effect
      // guards itself with, so the two are not the same value read in one
      // effect and written in another.
      setBootstrapDone(true);

      // Any pages after the first get their own tabs. Sequential rather than
      // concurrent so they land in the configured order — `create_tab`
      // appends, and racing them would shuffle the strip.
      if (!launched && !sessionOffered && mode === "pages") {
        for (const page of pages.slice(1)) {
          await openNewTab(resolve(page)).catch(() => null);
        }
      }
      // Not a placeholder when it holds the link this launch was for: the
      // restore closes the blank tab it opened behind the prompt, and
      // closing the page the person clicked to get here would be the one
      // thing they would notice.
      placeholderTabIdRef.current = launched ? null : (placeholder?.id ?? null);

      // Habit suggestion (see lib/habitMemory.ts) — skipped entirely when a
      // session-restore prompt is already up this launch, so the user never
      // sees two competing startup dialogs at once; someone restoring their
      // last session already gets their usual tabs back through that path.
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

  // Opens the tabs the startup prompt is offering, then dismisses it.
  const restorePendingSession = useCallback(async () => {
    const session = pendingSessionRef.current;
    if (!session) return;
    setPendingSession(null);

    // Each tab is opened defensively and the saved entries are kept aligned
    // with what actually opened: a single failing url (an unparseable entry
    // in a corrupted session file) must not abort the rest of the restore.
    // Positional matching in `applyRestoredTabSet` is why `restoredEntries`
    // is tracked separately rather than reusing `session.tabs`.
    //
    // Only the first saved tab gets a real, live webview (openNewTab) and
    // becomes active; every other one is added suspended (openRestoredTab)
    // — relaunching with a couple dozen saved tabs used to spin up that many
    // WebView2 renderer processes back to back before the window was even
    // usable, for tabs the user hadn't looked at yet. They load for real the
    // moment the user actually switches to one, the same as any other
    // idle-suspended tab resuming.
    const opened: TabInfo[] = [];
    const restoredEntries: WorkspaceTab[] = [];
    for (const savedTab of session.tabs) {
      try {
        const tab =
          opened.length === 0
            ? await openNewTab(savedTab.url, false)
            : await openRestoredTab(savedTab.url, savedTab.title, false);
        opened.push(tab);
        restoredEntries.push(savedTab);
      } catch {
        // Skip just this tab; a partial restore beats no restore.
      }
    }
    if (opened.length === 0) return;
    applyRestoredTabSet(opened, restoredEntries, session.groups);

    // Drop the blank tab the bootstrap opened, now that real tabs exist —
    // only after something actually opened, so a fully failed restore never
    // leaves the window with no tabs at all.
    const placeholderId = placeholderTabIdRef.current;
    placeholderTabIdRef.current = null;
    if (placeholderId) {
      await closeTab(placeholderId).catch(() => {});
    }
  }, [openNewTab, openRestoredTab, applyRestoredTabSet, closeTab]);

  // Declines the offer. The session file is deliberately left alone: it gets
  // overwritten by this run's own snapshot when the window closes, so
  // declining doesn't destroy anything and doesn't cause a re-prompt either.
  // "Restore without asking": the prompt is exactly the friction this
  // setting turns off, so the offer is accepted as soon as it appears.
  // `restorePendingSession` clears `pendingSession` on entry, so this can't
  // fire twice for the same session.
  useEffect(() => {
    if (!pendingSession || !settings.restoreSessionWithoutAsking) return;
    void restorePendingSession();
  }, [pendingSession, settings.restoreSessionWithoutAsking, restorePendingSession]);

  const dismissPendingSession = useCallback(() => {
    setPendingSession(null);
  }, []);

  // Opens every suggested habit site as its own new tab and clears the
  // prompt. Doesn't touch pinned/group state the way session restore's
  // applyRestoredTabSet does — these are ordinary fresh tabs, not a saved
  // arrangement being reconstructed.
  const openHabitSites = useCallback(() => {
    const sites = pendingHabitSites;
    setPendingHabitSites(null);
    if (!sites) return;
    // One after another, as the startup pages are: opened all at once they
    // raced each other through `create_tab` and landed in whatever order the
    // webviews happened to come up in.
    void (async () => {
      for (const site of sites) await openNewTab(site.url).catch(() => null);
    })();
  }, [pendingHabitSites, openNewTab]);

  const dismissHabitSites = useCallback(() => {
    setPendingHabitSites(null);
  }, []);

  // Auto-saves the current tab set as the "last session" snapshot right
  // before the window actually closes, so it can be restored on the next
  // launch (see the bootstrap effect above) — Tauri's close event is
  // preventable specifically for this kind of "do async work, then really
  // close" flow. `snapshotRef` sidesteps re-registering the listener (and
  // its `destroy()` call racing a fresh one) on every tab/group change by
  // always reading the latest snapshot builder at close time instead.
  const snapshotRef = useRef(buildWorkspaceSnapshot);
  // Same reasoning as `snapshotRef`: the close handler is registered once
  // and must still see the current tab count and settings when it fires.
  const closeGuardRef = useRef({
    tabCount: rawTabs.length,
    warn: settings.warnClosingMultipleTabs,
  });
  // Both refreshed after the render. The window-close handler that reads them
  // is registered once and fires from the OS, never during a render, so this
  // is the same value at the only moment it is asked for.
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
    let closing = false;
    void appWindow
      .onCloseRequested(async (event) => {
        // Second time through (see the `close()` fallback below): don't
        // preventDefault, so the window actually closes.
        if (closing) return;
        closing = true;
        event.preventDefault();

        // Nothing in here may prevent the window from closing. This handler
        // cancels the real close and takes responsibility for finishing it,
        // so any unhandled failure between here and `destroy()` leaves the
        // window permanently open with the close button appearing dead.
        // One click here can close a window full of tabs, so it asks first
        // (`Settings::warn_closing_multiple_tabs`). Declining leaves the
        // window exactly as it was — `closing` is reset so the next attempt
        // asks again rather than closing silently.
        if (closeGuardRef.current.warn && closeGuardRef.current.tabCount > 1) {
          // `askBeforeClosing` is stable (it only touches refs and a
          // setter), so unlike the values above it can be closed over
          // directly — the handler still registers exactly once.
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
          // A session still waiting on "Restore N tabs?" stays on disk
          // rather than being replaced by the one blank tab opened beside
          // the question (see the periodic save above).
          if (snapshot.tabs.length > 0 || (sawRealTabsRef.current && !pendingSessionRef.current)) {
            await saveSession(snapshot.tabs, snapshot.groups);
          }
        } catch (e) {
          console.error("[session] failed to save on close", e);
        }

        // Where the window is, for the next launch. Before `destroy()`,
        // which is the point after which there is nothing to measure. Only
        // the first window's: it is the one a launch opens.
        try {
          if (isMainWindow()) await saveWindowGeometry();
        } catch (e) {
          console.error("[window] failed to save geometry", e);
        }

        try {
          await appWindow.destroy();
        } catch (e) {
          // Fall back to a plain close: `closing` is already true, so the
          // guard above lets this one through to the default handling
          // instead of cancelling it again.
          console.error("[window] destroy failed, falling back to close", e);
          void appWindow.close();
        }
      })
      .then((fn) => {
        unlisten = fn;
      });
    return () => {
      unlisten?.();
    };
  }, [askBeforeClosing]);

  // A profile switch restarts the app without passing through the close
  // handler above, so it asks for the same save first and waits for this
  // answer (see `switch_profile` in src-tauri/src/commands/profiles.rs).
  useEffect(() => {
    const unlisten = listen("flush-session", async () => {
      try {
        const snapshot = snapshotRef.current();
        if (snapshot.tabs.length > 0 || (sawRealTabsRef.current && !pendingSessionRef.current)) {
          await saveSession(snapshot.tabs, snapshot.groups);
        }
        await saveWindowGeometry();
      } catch (e) {
        console.error("[session] failed to save before switching profile", e);
      }
      void sessionFlushed();
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  // The three toggles below all decide the new value *outside* the state
  // updater and fire their IPC there too. A `setState` updater has to be a
  // pure function of `prev`: React may call it more than once for a single
  // update (StrictMode's double-invocation, a re-render during concurrent
  // rendering), so a command sent from inside one is sent as many times as
  // the updater happens to run.
  const togglePinned = useCallback(
    (tabId: string) => {
      const pinned = !pinnedTabIds.has(tabId);
      setPinnedTabIds((prev) => {
        const next = new Set(prev);
        if (pinned) next.add(tabId);
        else next.delete(tabId);
        return next;
      });
      // Mirrored into Rust so the idle-suspend sweep can exclude pinned
      // tabs without a round trip to the frontend on every check.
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

  // Closing the last tab: every browser closes the window rather than
  // leaving an empty frame with no way back except the New Tab shortcut.
  // `Settings::close_window_on_last_tab` turns that off for anyone who
  // prefers a fresh New Tab page instead.
  // Which tab comes to the front when `id`, the one in front, closes: the
  // next one along the strip as it is drawn, else the one before -- skipping
  // tabs folded away in collapsed groups, which would only reopen them.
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
      // Whether this was the last tab comes back from `closeTab` itself
      // (computed inside its `setTabs` updater against the actually-latest
      // state), not from `rawTabs.length` read here beforehand — two tabs
      // closed back-to-back both saw the same pre-close count and neither
      // ever fired the close-window/open-new-tab fallback below, and the
      // window was only rescued by an unrelated 600ms safety net that
      // ignores `closeWindowOnLastTab` entirely. See `closeTab`'s comment.
      const closing = tabs.find((tab) => tab.id === id);
      if (closing && !closing.incognito) {
        const positions = closedPositionsRef.current;
        positions.push({ url: closing.url, index: tabs.indexOf(closing) });
        if (positions.length > 25) positions.shift();
      }
      const { remaining, closingWindow } = await closeTab(id, successorOf(id));
      if (remaining > 0 || closingWindow) return;
      // With `closeWindowOnLastTab` on, Rust's `close_tab` has already asked
      // the window to close, through the same close handler as the titlebar
      // button. Asking a second time from here was worse than redundant: the
      // handler lets a repeat request through unprevented, so the window went
      // down before the session save it was waiting on had finished.
      // Rust keeps the first window open while others are, setting or not,
      // so an empty one gets its New Tab whenever Rust is not closing it.
      void openNewTab();
    },
    [closeTab, openNewTab, successorOf, tabs],
  );

  const reopenLastClosedTab = useCallback(async () => {
    const positions = closedPositionsRef.current;
    const remembered = positions[positions.length - 1];
    const tab = await reopenLastClosedTabRaw();
    if (!tab) return;
    if (remembered && remembered.url === tab.url) {
      positions.pop();
      placementRef.current = { id: tab.id, index: remembered.index };
      // The order effect may already have run for this tab (the
      // `tab-created` event lands before the command's reply); move it now.
      setOrder((prev) => {
        if (!prev.includes(tab.id)) return prev;
        const rest = prev.filter((id) => id !== tab.id);
        const at = Math.min(remembered.index, rest.length);
        return [...rest.slice(0, at), tab.id, ...rest.slice(at)];
      });
    }
  }, [reopenLastClosedTabRaw]);

  // A page closing itself with `window.close()`. Rust decides *whether* to
  // honour it (only for tabs a page opened — see `script_opened_tabs` in
  // state/browser_state.rs) and hands the decision here rather than closing
  // the webview itself, because the strip has no other way to learn a tab
  // went away. Through `closeTabOrWindow`, like the close button: a popup
  // that was the last tab left the window with no tabs at all when
  // `closeWindowOnLastTab` is off.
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
