import { WebContentsView, type WebContents } from "electron";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import type { TabInfo } from "../../shared/ipc";
import { NEW_TAB_URL, internalAddressOf, resolveInternalPage } from "../../shared/internalPages";
import { isWebContent } from "../lib/urlPolicy";
import { isAllowedTabUrl, lockTabNavigation, lockUiNavigation } from "../security";
import type { PageScripts } from "./PageScripts";
import type { SessionKey, SessionManager } from "./SessionManager";
import type { DriftWindow, WindowManager } from "./WindowManager";

/** The host of an address, or the address itself when it has none; the stand-in for a missing title. */
export function hostnameOrUrl(url: string): string {
  try {
    return new URL(url).hostname || url;
  } catch {
    return url;
  }
}

interface TabRecord {
  info: TabInfo;
  windowId: string;
  view: WebContentsView;
  /** A browser page (gets the UI preload) as opposed to web content (gets none). */
  internal: boolean;
  /** True while the blank page is loaded and the page scripts are being installed: nothing to report yet. */
  settling: boolean;
}

export type TabManagerEvents = {
  /** A tab now exists; `background` is true when it was opened without taking focus. */
  created: [TabInfo, string, boolean];
  closed: [string, string];
  /** Address or title changed (same-document moves and title changes included). */
  updated: [TabInfo, string];
  activated: [string, string];
  /** A page started or stopped loading. */
  loading: [string, string, boolean];
  /** The main frame went to a new address (`inPage` for a `#fragment` or pushState move). */
  navigated: [TabInfo, string, { inPage: boolean }];
  /** The page title changed to a real one. */
  titled: [TabInfo, string];
  favicon: [string, string, string];
  /** The keyboard focus moved into a tab's page (a click on it, or the tab being brought forward). */
  pageFocused: [string];
  /** Back/forward availability changed. */
  navState: [string, string, { back: boolean; forward: boolean }];
};

export interface CreateTabOptions {
  windowId: string;
  url?: string;
  incognito?: boolean;
  background?: boolean;
}

/**
 * The only way to create, close, move, activate or look up tabs. Feature code
 * never builds a WebContentsView of its own; that is what lets an extension
 * layer (ours, or electron-chrome-extensions later) see every tab.
 */
export class TabManager extends EventEmitter<TabManagerEvents> {
  private readonly tabs = new Map<string, TabRecord>();
  private readonly active = new Map<string, string>(); // windowId -> tabId

  constructor(
    private readonly windows: WindowManager,
    private readonly sessions: SessionManager,
    private readonly uiPreload: string,
    private readonly registerUi: (wc: WebContents) => void,
    private readonly scripts: PageScripts,
  ) {
    super();
  }

  private readonly viewHooks: ((wc: WebContents, info: TabInfo) => void)[] = [];

  /** Runs `fn` for the page of every web tab, including the pages that replace one, as it is created. */
  onView(fn: (wc: WebContents, info: TabInfo) => void): void {
    this.viewHooks.push(fn);
  }

  /** Tabs closed in each window, newest last, so "reopen closed tab" can bring them back. */
  private readonly closedTabs = new Map<string, { url: string; title: string }[]>();

  /** The tabs closed in `windowId`, most recently closed first. */
  recentlyClosed(windowId: string): TabInfo[] {
    return [...(this.closedTabs.get(windowId) ?? [])].reverse().map((t, i) => ({ id: `closed-${i}`, url: t.url, title: t.title, incognito: false }));
  }

  /** Opens the most recently closed tab of `windowId` again; null when there is none. */
  reopenClosed(windowId: string): TabInfo | null {
    const stack = this.closedTabs.get(windowId);
    const last = stack?.pop();
    return last ? this.create({ windowId, url: last.url }) : null;
  }

  list(windowId: string): TabInfo[] {
    return [...this.tabs.values()].filter((t) => t.windowId === windowId).map((t) => t.info);
  }

  get(id: string): TabInfo | undefined {
    return this.tabs.get(id)?.info;
  }

  activeOf(windowId: string): string | undefined {
    return this.active.get(windowId);
  }

  /** The window a tab is in. */
  windowIdOf(id: string): string | undefined {
    return this.tabs.get(id)?.windowId;
  }

  /** The tab a webContents belongs to, if it is one of ours. */
  tabOf(wc: WebContents): { id: string; windowId: string } | undefined {
    for (const t of this.tabs.values()) if (t.view.webContents === wc) return { id: t.info.id, windowId: t.windowId };
    return undefined;
  }

  /** For the extension adapter and the task manager only. */
  webContentsOf(id: string): WebContents | undefined {
    return this.tabs.get(id)?.view.webContents;
  }

  create(opts: CreateTabOptions): TabInfo {
    const win = this.windows.get(opts.windowId);
    if (!win) throw new Error("no such window");
    const address = opts.url?.trim() || NEW_TAB_URL;
    // Everything opened in a private window is private.
    const rec = this.build(win, address, !!opts.incognito || win.incognito);
    this.tabs.set(rec.info.id, rec);
    this.emit("created", rec.info, win.id, !!opts.background);
    if (!opts.background) this.activate(rec.info.id);
    return rec.info;
  }

  activate(id: string): void {
    const rec = this.tabs.get(id);
    if (!rec) return;
    const win = this.windows.get(rec.windowId);
    if (!win) return;
    win.show(rec.view);
    rec.view.webContents.focus();
    this.active.set(win.id, id);
    this.emit("activated", id, win.id);
  }

  /** Closes a tab; `next` is the tab to show afterwards if the closed one was on screen. */
  close(id: string, next?: string): void {
    const rec = this.tabs.get(id);
    if (!rec) return;
    const win = this.windows.get(rec.windowId);
    const wasActive = this.active.get(rec.windowId) === id;
    win?.release(rec.view);
    this.tabs.delete(id);
    // A private tab leaves no trace to reopen; a browser page or blank tab is not worth reopening.
    if (!rec.info.incognito && isWebContent(rec.info.url)) {
      const stack = this.closedTabs.get(rec.windowId) ?? [];
      stack.push({ url: rec.info.url, title: rec.info.title });
      if (stack.length > 25) stack.shift();
      this.closedTabs.set(rec.windowId, stack);
    }
    rec.view.webContents.close();
    this.emit("closed", id, rec.windowId);
    if (wasActive) {
      this.active.delete(rec.windowId);
      const fallback = next && this.tabs.has(next) ? next : this.list(rec.windowId).at(-1)?.id;
      if (fallback) this.activate(fallback);
    }
  }

  /** Loads `url` in a tab. Moving between a browser page and web content swaps the view. */
  navigate(id: string, url: string): void {
    const rec = this.tabs.get(id);
    if (!rec) return;
    const internalTarget = resolveInternalPage(url);
    if (!internalTarget && !isAllowedTabUrl(url)) throw new Error("navigation to this address is not allowed");
    if (!!internalTarget !== rec.internal) {
      this.swapView(rec, url);
      return;
    }
    void rec.view.webContents.loadURL(internalTarget ?? url);
  }

  /** Hides or shows a tab's page without closing it (for the moments the UI needs the space under it). */
  setVisible(id: string, visible: boolean): void {
    this.tabs.get(id)?.view.setVisible(visible);
  }

  goBack(id: string): void {
    this.tabs.get(id)?.view.webContents.navigationHistory.goBack();
  }

  goForward(id: string): void {
    this.tabs.get(id)?.view.webContents.navigationHistory.goForward();
  }

  reload(id: string): void {
    this.tabs.get(id)?.view.webContents.reload();
  }

  /** Moves a tab to another window (tab tear-off, merge). */
  moveToWindow(id: string, windowId: string): void {
    const rec = this.tabs.get(id);
    const to = this.windows.get(windowId);
    if (!rec || !to || rec.windowId === windowId) return;
    const from = this.windows.get(rec.windowId);
    const wasActive = this.active.get(rec.windowId) === id;
    from?.release(rec.view);
    if (wasActive) this.active.delete(rec.windowId);
    rec.windowId = windowId;
    this.activate(id);
    const fallback = from && this.list(from.id).at(-1)?.id;
    if (from && wasActive && fallback) this.activate(fallback);
  }

  /** Builds the view for `address`. With `target`, that existing record takes the new view over. */
  private build(win: DriftWindow, address: string, incognito: boolean, target?: TabRecord): TabRecord {
    const internalUrl = resolveInternalPage(address);
    const internal = internalUrl !== null;
    if (!internal && !isAllowedTabUrl(address)) throw new Error("this address cannot be opened in a tab");
    let key: SessionKey = { kind: "regular" };
    if (incognito) {
      win.privateKey ??= this.sessions.newPrivateKey();
      key = win.privateKey;
    }
    const view = new WebContentsView({
      webPreferences: {
        session: this.sessions.get(key),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        // Only the browser's own pages get the bridge. Web content gets no preload at all.
        preload: internal ? this.uiPreload : undefined,
      },
    });
    const wc = view.webContents;
    let rec: TabRecord;
    if (target) {
      rec = target;
      rec.view = view;
      rec.internal = internal;
      rec.info.url = address;
      rec.info.title = "";
      rec.settling = false;
    } else {
      rec = { info: { id: randomUUID(), url: address, title: "", incognito }, windowId: win.id, view, internal, settling: false };
    }
    if (internal) {
      this.registerUi(wc);
      lockUiNavigation(wc);
    } else {
      lockTabNavigation(wc, (u) => this.create({ windowId: rec.windowId, url: u, incognito }));
    }
    this.watch(rec);
    if (internalUrl === null) for (const hook of this.viewHooks) hook(wc, rec.info);
    if (internalUrl !== null) {
      void wc.loadURL(internalUrl);
    } else {
      // The page scripts must be in place before the first byte of the page is read. The DevTools
      // protocol only answers once the view has a page, so a blank one comes first (and is not
      // reported as a navigation).
      const ctx = { tabId: rec.info.id, incognito, windowId: win.id };
      rec.settling = true;
      void wc
        .loadURL("about:blank")
        .then(() => this.scripts.install(wc, ctx))
        .catch((e) => console.error("could not install page scripts:", e))
        .then(() => {
          rec.settling = false;
          if (!wc.isDestroyed()) void wc.loadURL(address);
        });
    }
    return rec;
  }

  private swapView(rec: TabRecord, url: string): void {
    const win = this.windows.get(rec.windowId);
    if (!win) return;
    const wasActive = this.active.get(win.id) === rec.info.id;
    const old = rec.view;
    win.release(old);
    this.build(win, url, rec.info.incognito, rec);
    old.webContents.close();
    if (wasActive) this.activate(rec.info.id);
  }

  private watch(rec: TabRecord): void {
    const wc = rec.view.webContents;
    const push = () => this.emit("updated", rec.info, rec.windowId);
    const navState = () => {
      if (wc.isDestroyed()) return;
      const h = wc.navigationHistory;
      this.emit("navState", rec.info.id, rec.windowId, { back: h.canGoBack(), forward: h.canGoForward() });
    };
    // A browser page shows its sentinel address; a web page shows what it loaded.
    const addressOf = (url: string) => internalAddressOf(url) ?? url;
    const moved = (url: string, inPage: boolean) => {
      if (rec.settling) return;
      rec.info.url = addressOf(url);
      // Until the page names itself, the host stands in for a title.
      if (!inPage) rec.info.title = hostnameOrUrl(rec.info.url);
      push();
      this.emit("navigated", rec.info, rec.windowId, { inPage });
      navState();
    };
    wc.on("focus", () => this.emit("pageFocused", rec.windowId));
    wc.on("did-start-loading", () => {
      if (!rec.settling) this.emit("loading", rec.info.id, rec.windowId, true);
    });
    wc.on("did-stop-loading", () => {
      if (rec.settling) return;
      this.emit("loading", rec.info.id, rec.windowId, false);
      navState();
    });
    wc.on("page-title-updated", (_e, title) => {
      if (rec.settling || title.trim() === "") return;
      rec.info.title = title;
      push();
      this.emit("titled", rec.info, rec.windowId);
    });
    wc.on("did-navigate", (_e, url) => moved(url, false));
    wc.on("did-navigate-in-page", (_e, url, isMainFrame) => {
      if (isMainFrame) moved(url, true);
    });
    wc.on("page-favicon-updated", (_e, favicons) => {
      if (favicons[0]) this.emit("favicon", rec.info.id, rec.windowId, favicons[0]);
    });
  }
}
