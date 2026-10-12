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
} from "../lib/tauriApi";
import {
  adoptCreatedTab,
  isPendingTabId,
  makePendingTab,
  settlePendingTab,
} from "../lib/pendingTabs";
import { reportFailure } from "../lib/notice";

interface TabUpdatedPayload {
  id: string;
  url: string;
  title?: string;
}

export function useTabs() {
  const [tabs, setTabs] = useState<TabInfo[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);

  // Tab ids, most recently active first. Maintained here — at every point
  // that actually changes the active tab — rather than in an effect watching
  // `activeTabId`: the recency order is a fact about what just happened, not
  // something to re-derive after a render, and mutating a ref from an effect
  // is exactly the pattern React's lint rules reject.
  //
  // Two consumers, both in TabSystemContext: Ctrl+Tab in most-recently-used
  // order, and "open new tab next to current", which needs the tab a new one
  // was opened from.
  const recentRef = useRef<string[]>([]);
  const activeIdRef = useRef<string | null>(null);
  // A mirror of `tabs` for the callbacks that need to *look* at the strip
  // without being rebuilt whenever it changes — `openNewTab` below is
  // registered as an event handler in App.tsx, and an identity that changed
  // on every tab open/close would tear that listener down and rebuild it
  // constantly. Updated in an effect rather than during render, which is
  // the pattern React's lint rules allow.
  const tabsRef = useRef<TabInfo[]>([]);
  // Placeholders closed before create_tab returned; see `closeTab`.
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

  // A window opened by dragging a tab out starts from the tabs Rust has
  // already put in it, not from a fresh tab of its own.
  const adoptWindowTabs = useCallback(
    (list: TabInfo[], active: string | null) => {
      setTabs((prev) => [...prev, ...list.filter((tab) => !prev.some((p) => p.id === tab.id))]);
      if (active) activate(active);
    },
    [activate],
  );

  // A tab dragged out of this window into a new one. Rust has already
  // brought the neighbour forward (`next`) when the moved tab was in front.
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

  // Every path that opens a tab (openNewTab below, restoring the
  // auto-saved last session — see TabSystemContext.tsx's bootstrap
  // effect) ultimately calls Rust's create_tab, which
  // broadcasts this once the webview is up — see commands/tabs.rs's own
  // comment on the emit. Deduplicated against `tabs` already containing the
  // id so this doesn't double-add the tab openNewTab's own caller already
  // appended locally.
  useEffect(() => {
    const unlisten = listen<TabInfo & { background?: boolean }>("tab-created", (event) => {
      const { background, ...tab } = event.payload;
      setTabs((prev) => adoptCreatedTab(prev, tab));
      // A background tab (a link opened in a new tab while
      // `focusTabOpenedFromLink` is off) joins the strip without stealing
      // focus — everything else create_tab makes active.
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
        // Keep the existing title if the event doesn't include one — this
        // happens on PageLoadEvent::Finished for regular pages (title is
        // omitted so DocumentTitleChanged's real title isn't overwritten).
        const nextTitle = title ?? existing.title;
        if (existing.url === url && existing.title === nextTitle) return prev;
        return prev.map((t) => (t.id === id ? { ...t, url, title: nextTitle } : t));
      });
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  // General "open a new tab and actually track it" — anything that creates a
  // tab has to go through this (not call the raw tauriApi.createTab
  // directly), or the tab exists natively but is invisible to the tab bar
  // (never added to `tabs`) and effectively lost the moment focus moves to
  // any other tab. Returns the created tab so callers restoring a saved set
  // (last-session bootstrap) can re-apply pinned/grouping positionally once
  // every tab in the set has been opened.
  //
  // One of the browser's own pages (`browser://…`) is *switched to* rather
  // than opened again if it is already somewhere in the strip. Picking
  // "Hidden bookmarks" from the menu while it is open is a request to look
  // at it, and answering with a second identical tab gives two tabs with
  // the same name, one of which goes stale the moment anything changes.
  //
  // Deliberately here rather than in the menu's own handler: the same pages
  // are opened from the toolbar's Downloads button, the trackers indicator
  // and the command palette, and a rule that lived in one caller would be a
  // rule the other three quietly broke. Ordinary web URLs are untouched —
  // opening a second tab on the same site is a normal thing to want — and
  // an incognito tab never adopts a regular one, or the page would be
  // reached in the wrong session.
  const openNewTab = useCallback(
    async (url?: string, incognitoAsked?: boolean, background?: boolean, forceNew?: boolean) => {
      // A blank tab opened from a private one is private too: the `+`, Ctrl+T
      // and the menu all land here, and none of them should have to remember
      // to ask. Only a blank tab – the browser's own pages (Settings,
      // Downloads…) are not made private, and a tab opened for an address
      // keeps whatever the caller said.
      const fromPrivateTab = tabsRef.current.some((t) => t.id === activeIdRef.current && t.incognito);
      const blank = !url || url === NEW_TAB_URL;
      const incognito = incognitoAsked ?? (fromPrivateTab && blank ? true : undefined);
      if (url?.startsWith("browser://") && !incognito && !forceNew) {
        const existing = tabsRef.current.find((t) => t.url === url && !t.incognito);
        if (existing) {
          await switchTab(existing.id);
          activate(existing.id);
          return existing;
        }
      }
      // A blank tab is the browser's own page and is up within a frame or two,
      // so there is nothing to bridge with a placeholder: Rust announces the
      // tab at the moment its page comes to the front (see `create_tab_in`),
      // and the strip gains it and the page changes together. A placeholder
      // here made the tab appear first and the page follow a beat later.
      if (blank && !background) {
        const tab = await createTab(url, incognito, background).catch((e: unknown) => {
          reportFailure(e);
          throw e;
        });
        setTabs((prev) => (prev.some((t) => t.id === tab.id) ? prev : [...prev, tab]));
        activate(tab.id);
        return tab;
      }
      // Shown at once so the strip reacts to the click; see lib/pendingTabs.
      const placeholder = makePendingTab(url, incognito ?? false);
      setTabs((prev) => [...prev, placeholder]);
      // Building the page's webview keeps the window's thread busy for a
      // while, and it used to start in the same frame the tab began sliding
      // in: the entrance froze half-drawn and then jumped. Letting the strip
      // finish its own movement first puts the stall after the animation
      // instead of through it. A background tab has no entrance to protect.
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
        // Closed while it was still being created.
        await apiCloseTab(tab.id).catch(() => {});
        setTabs((prev) => prev.filter((t) => t.id !== tab.id));
        return tab;
      }
      setTabs((prev) => settlePendingTab(prev, placeholder.id, tab));
      // A background tab joins the strip without taking the screen. Leaving
      // `activeTabId` alone is the whole of it: Rust has already skipped the
      // show/hide swap for the same reason (see `create_tab`'s `background`).
      if (!background) activate(tab.id);
      return tab;
    },
    [activate],
  );

  // Session restore's lazy-loading counterpart to openNewTab: adds the tab
  // to the strip WITHOUT making it active or spinning up a webview for it
  // (see tauriApi.ts's createSuspendedTab / the Rust command's own doc
  // comment). Deliberately does not touch activeTabId — every placeholder
  // restored this way stays suspended until the user actually clicks it,
  // which is the entire point.
  const openRestoredTab = useCallback(async (url: string, title: string, incognito: boolean) => {
    const tab = await createSuspendedTab(url, title, incognito);
    setTabs((prev) => (prev.some((t) => t.id === tab.id) ? prev : [...prev, tab]));
    return tab;
  }, []);

  // Unlike openNewTab, this goes through commands::tabs::reopen_closed_tab
  // directly (not the raw create_tab wrapper) since the backend also needs
  // to pop its own recently-closed stack atomically with creating the tab —
  // doing that as two separate calls could race a second Ctrl+Shift+T press.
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

  // The strip highlights the tab as soon as it is clicked, not once Rust has
  // swapped the webviews: waiting for that round trip made every switch feel
  // like it lagged a beat behind the click. Rolled back if the switch fails.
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
      // A placeholder has no tab in Rust yet. It leaves the strip at once, and
      // `openNewTab` closes the real tab the moment create_tab returns it —
      // ignoring the click left a tab that "would not close" for as long as
      // the webview took to come up, which with many tabs opening is a while.
      if (isPendingTabId(id)) {
        cancelledPendingRef.current.add(id);
        setTabs((prev) => prev.filter((t) => t.id !== id));
        return { remaining: Math.max(tabsRef.current.length - 1, 1), closingWindow: false };
      }
      const { next: nextActive, remaining, closingWindow } = await apiCloseTab(id, next);
      // `remaining` is Rust's count, taken as it removed the tab. It used to
      // be read out of the `setTabs` updater below, but React only runs an
      // updater on the spot when nothing else is queued for this component:
      // with two closes in flight ("Close other tabs") the second one's
      // updater was deferred, `remaining` stayed 0, and the caller closed
      // the whole window over the tabs that were still open.
      setTabs((prev) => prev.filter((t) => t.id !== id));
      forget(id);
      // Only the closed tab's own successor changes focus — closing a
      // background tab leaves you where you were.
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
