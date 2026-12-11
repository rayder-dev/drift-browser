import { WebContentsView, type WebContents } from "electron";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import type { TabInfo } from "../../shared/ipc";
import { NEW_TAB_URL, errorPageTarget, internalAddressOf, resolveInternalPage } from "../../shared/internalPages";
import { isWebContent } from "../lib/urlPolicy";
import { isAllowedTabUrl, lockTabNavigation, lockUiNavigation } from "../security";
import { ownedKeysFor, pageKeyFor, typingKindFor, type OwnedKeys } from "./pageKeys";
import type { PageScripts } from "./PageScripts";
import { Trail } from "./trail";
import type { SessionKey, SessionManager } from "./SessionManager";
import { appIconPath, type DriftWindow, type WindowManager } from "./WindowManager";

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
  internal: boolean;
  trail: Trail;
  settling: boolean;
  fresh?: boolean;
  pendingUrl?: string;
  suspended: boolean;
  editableTop?: boolean;
  editableFrames?: number;
}

export type TabManagerEvents = {
  created: [TabInfo, string, boolean];
  closed: [string, string];
  updated: [TabInfo, string];
  activated: [string, string];
  loading: [string, string, boolean];
  navigated: [TabInfo, string, { inPage: boolean }];
  titled: [TabInfo, string];
  favicon: [string, string, string];
  pageFocused: [string, string];
  navState: [string, string, { back: boolean; forward: boolean }];
  suspended: [string, string];
  resumed: [string, string];
};

export interface CreateTabOptions {
  windowId: string;
  url?: string;
  incognito?: boolean;
  background?: boolean;
}

export class TabManager extends EventEmitter<TabManagerEvents> {
  private readonly tabs = new Map<string, TabRecord>();
  private readonly active = new Map<string, string>();

  constructor(
    private readonly windows: WindowManager,
    private readonly sessions: SessionManager,
    private readonly uiPreload: string,
    private readonly registerUi: (wc: WebContents) => void,
    private readonly scripts: PageScripts,
  ) {
    super();
    this.setMaxListeners(50);
  }

  private ownedKeys: OwnedKeys = ownedKeysFor();

  focusLinkTabs: () => boolean = () => true;

  openExternal: (url: string, windowId: string, page: WebContents) => void = () => {};

  setShortcutOverrides(overrides: Record<string, string>): void {
    this.ownedKeys = ownedKeysFor(overrides);
  }

  private readonly viewHooks: ((wc: WebContents, info: TabInfo) => void)[] = [];

  onView(fn: (wc: WebContents, info: TabInfo) => void): void {
    this.viewHooks.push(fn);
  }

  private readonly internalViewHooks: ((wc: WebContents, info: TabInfo) => void)[] = [];

  onInternalView(fn: (wc: WebContents, info: TabInfo) => void): void {
    this.internalViewHooks.push(fn);
  }

  private readonly closedTabs = new Map<string, { url: string; title: string }[]>();

  recentlyClosed(windowId: string): TabInfo[] {
    return [...(this.closedTabs.get(windowId) ?? [])].reverse().map((t, i) => ({ id: `closed-${i}`, url: t.url, title: t.title, incognito: false }));
  }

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

  windowIdOf(id: string): string | undefined {
    return this.tabs.get(id)?.windowId;
  }

  closeIfOnlyForDownload(wc: WebContents): void {
    const tab = this.tabOf(wc);
    const rec = tab && this.tabs.get(tab.id);
    if (!tab || !rec || rec.internal || rec.settling || this.list(tab.windowId).length < 2) return;
    const url = wc.getURL();
    if (url !== "" && url !== "about:blank") return;
    setTimeout(() => {
      if (this.tabs.get(tab.id) === rec && !wc.isDestroyed() && ["", "about:blank"].includes(wc.getURL())) {
        this.windows.get(tab.windowId)?.send("tab-context-action", { action: "close", tabId: tab.id });
      }
    }, 400);
  }

  tabOf(wc: WebContents): { id: string; windowId: string } | undefined {
    for (const t of this.tabs.values()) if (!t.suspended && t.view.webContents === wc) return { id: t.info.id, windowId: t.windowId };
    return undefined;
  }

  setEditableFocus(id: string, top: boolean, editable: boolean): void {
    const rec = this.tabs.get(id);
    if (!rec) return;
    if (top) rec.editableTop = editable;
    else rec.editableFrames = Math.max(0, (rec.editableFrames ?? 0) + (editable ? 1 : -1));
  }

  webContentsOf(id: string): WebContents | undefined {
    const rec = this.tabs.get(id);
    return rec && !rec.suspended ? rec.view.webContents : undefined;
  }

  isSuspended(id: string): boolean {
    return this.tabs.get(id)?.suspended === true;
  }

  all(): TabInfo[] {
    return [...this.tabs.values()].map((t) => t.info);
  }

  suspend(id: string): boolean {
    const rec = this.tabs.get(id);
    if (!rec || rec.suspended || rec.settling || this.active.get(rec.windowId) === id) return false;
    if (this.windows.get(rec.windowId)?.hasPane(rec.view)) return false;
    this.windows.get(rec.windowId)?.release(rec.view);
    rec.suspended = true;
    rec.view.webContents.close();
    this.emit("suspended", id, rec.windowId);
    return true;
  }

  resume(id: string): boolean {
    const rec = this.tabs.get(id);
    if (!rec) return false;
    if (!rec.suspended) return true;
    const win = this.windows.get(rec.windowId);
    if (!win) return false;
    const title = rec.info.title;
    const url = rec.info.url;
    const oldView = rec.view;
    rec.suspended = false;
    try {
      this.build(win, url, rec.info.incognito, rec);
    } catch (e) {
      const made = rec.view;
      rec.view = oldView;
      rec.suspended = true;
      if (made !== oldView && !made.webContents.isDestroyed()) made.webContents.close();
      rec.info.url = url;
      rec.info.title = title;
      rec.settling = false;
      console.error("could not wake the tab:", e);
      return false;
    }
    rec.info.title = title;
    this.emit("updated", rec.info, rec.windowId);
    this.emit("resumed", id, rec.windowId);
    return true;
  }

  createSuspended(opts: { windowId: string; url: string; title: string; incognito?: boolean }): TabInfo {
    const win = this.windows.get(opts.windowId);
    if (!win) throw new Error("no such window");
    const incognito = !!opts.incognito || win.incognito;
    const key = incognito ? (win.privateKey ??= this.sessions.newPrivateKey()) : ({ kind: "regular" } as SessionKey);
    const view = new WebContentsView({ webPreferences: { session: this.sessions.get(key), sandbox: true, contextIsolation: true } });
    view.webContents.close();
    const rec: TabRecord = { info: { id: randomUUID(), url: opts.url, title: opts.title, incognito }, windowId: win.id, view, internal: false, trail: new Trail(), settling: false, suspended: true };
    this.tabs.set(rec.info.id, rec);
    this.emit("suspended", rec.info.id, win.id);
    return rec.info;
  }

  create(opts: CreateTabOptions): TabInfo {
    const win = this.windows.get(opts.windowId);
    if (!win) throw new Error("no such window");
    const address = opts.url?.trim() || NEW_TAB_URL;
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
    if (rec.suspended && !this.resume(id)) return;
    const full = win.pageFullscreenTab;
    if (full !== null && full !== id) this.endPageFullscreen(win, full);
    if (!win.isSplit) win.show(rec.view);
    if (!win.isSplit || win.hasPane(rec.view)) rec.view.webContents.focus();
    this.active.set(win.id, id);
    this.emit("activated", id, win.id);
  }

  private endPageFullscreen(win: DriftWindow, id: string): void {
    win.setPageFullscreen(id, false);
    const wc = this.tabs.get(id)?.view.webContents;
    if (wc && !wc.isDestroyed()) void wc.executeJavaScript("document.fullscreenElement && document.exitFullscreen()", true).catch(() => undefined);
  }

  showSplit(windowId: string, panes: { tabId: string; leftFrac: number; topFrac: number; widthFrac: number; heightFrac: number }[]): void {
    const win = this.windows.get(windowId);
    if (!win) return;
    const views: { view: WebContentsView; left: number; top: number; width: number; height: number }[] = [];
    for (const p of panes) {
      const rec = this.tabs.get(p.tabId);
      if (!rec || rec.windowId !== windowId) continue;
      if (rec.suspended && !this.resume(p.tabId)) continue;
      views.push({ view: rec.view, left: p.leftFrac, top: p.topFrac, width: p.widthFrac, height: p.heightFrac });
    }
    if (views.length === 0) return this.clearSplit(windowId);
    win.showSplit(views);
  }

  clearSplit(windowId: string): void {
    const win = this.windows.get(windowId);
    if (!win) return;
    win.clearSplit();
    const active = this.active.get(windowId);
    if (active) this.activate(active);
  }

  close(id: string, next?: string): void {
    const rec = this.tabs.get(id);
    if (!rec) return;
    const win = this.windows.get(rec.windowId);
    const wasActive = this.active.get(rec.windowId) === id;
    if (!rec.suspended) win?.release(rec.view);
    this.tabs.delete(id);
    if (!rec.info.incognito && isWebContent(rec.info.url)) {
      const stack = this.closedTabs.get(rec.windowId) ?? [];
      stack.push({ url: rec.info.url, title: rec.info.title });
      if (stack.length > 25) stack.shift();
      this.closedTabs.set(rec.windowId, stack);
    }
    if (!rec.suspended && !rec.view.webContents.isDestroyed()) rec.view.webContents.close();
    this.emit("closed", id, rec.windowId);
    if (wasActive) {
      this.active.delete(rec.windowId);
      const fallback = next && this.tabs.has(next) ? next : this.list(rec.windowId).at(-1)?.id;
      if (fallback) this.activate(fallback);
    }
  }

  closeAllIn(windowId: string): void {
    for (const rec of [...this.tabs.values()]) {
      if (rec.windowId !== windowId) continue;
      try {
        this.close(rec.info.id);
      } catch (e) {
        console.error(`could not close tab ${rec.info.id} with its window:`, e);
        this.tabs.delete(rec.info.id);
      }
    }
    this.active.delete(windowId);
    this.closedTabs.delete(windowId);
  }

  navigate(id: string, url: string, stepping = false): void {
    const rec = this.tabs.get(id);
    if (!rec) return;
    const internalTarget = resolveInternalPage(url, rec.info.incognito);
    if (!internalTarget && !isAllowedTabUrl(url)) throw new Error("navigation to this address is not allowed");
    if (rec.suspended) {
      const left = rec.info.url;
      if (!stepping && !!internalTarget !== (resolveInternalPage(left, rec.info.incognito) !== null)) rec.trail.leave(left);
      rec.info.url = url;
      rec.info.title = hostnameOrUrl(url);
      this.resume(id);
      if (this.active.get(rec.windowId) === id) this.activate(id);
      return;
    }
    if (!!internalTarget !== rec.internal) {
      const left = rec.info.url;
      this.swapView(rec, url);
      if (!stepping) rec.trail.leave(left);
      return;
    }
    if (rec.settling) {
      rec.pendingUrl = internalTarget ?? url;
      return;
    }
    void rec.view.webContents.loadURL(internalTarget ?? url);
  }

  setVisible(id: string, visible: boolean): void {
    const rec = this.tabs.get(id);
    if (rec && !rec.suspended) rec.view.setVisible(visible);
  }

  navAvailability(id: string): { back: boolean; forward: boolean } {
    const rec = this.tabs.get(id);
    const history = this.webContentsOf(id)?.navigationHistory;
    return { back: !!history?.canGoBack() || !!rec?.trail.canBack, forward: !!history?.canGoForward() || !!rec?.trail.canForward };
  }

  goBack(id: string): void {
    const rec = this.tabs.get(id);
    const history = this.webContentsOf(id)?.navigationHistory;
    if (history?.canGoBack()) return history.goBack();
    const to = rec?.trail.stepBack(rec.info.url);
    if (rec && to) this.navigate(id, to, true);
  }

  goForward(id: string): void {
    const rec = this.tabs.get(id);
    const history = this.webContentsOf(id)?.navigationHistory;
    if (history?.canGoForward()) return history.goForward();
    const to = rec?.trail.stepForward(rec.info.url);
    if (rec && to) this.navigate(id, to, true);
  }

  reload(id: string): void {
    if (this.isSuspended(id)) return void this.resume(id);
    const wc = this.webContentsOf(id);
    const failed = wc && errorPageTarget(wc.getURL());
    if (wc && failed) return void wc.loadURL(failed.url);
    wc?.reload();
  }

  moveToWindow(id: string, windowId: string): void {
    const rec = this.tabs.get(id);
    const to = this.windows.get(windowId);
    if (!rec || !to || rec.windowId === windowId) return;
    const from = this.windows.get(rec.windowId);
    const wasActive = this.active.get(rec.windowId) === id;
    if (from && from.pageFullscreenTab === id) this.endPageFullscreen(from, id);
    if (!rec.suspended) from?.release(rec.view);
    if (wasActive) this.active.delete(rec.windowId);
    rec.windowId = windowId;
    this.activate(id);
    const fallback = from && this.list(from.id).at(-1)?.id;
    if (from && wasActive && fallback) this.activate(fallback);
  }

  private build(win: DriftWindow, address: string, incognito: boolean, target?: TabRecord): TabRecord {
    const internalUrl = resolveInternalPage(address, incognito);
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
        disableHtmlFullscreenWindowResize: true,
        zoomMode: "isolated",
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
      rec.fresh = true;
      rec.pendingUrl = undefined;
    } else {
      rec = { info: { id: randomUUID(), url: address, title: "", incognito }, windowId: win.id, view, internal, trail: new Trail(), settling: false, fresh: true, suspended: false };
    }
    if (internal) {
      this.registerUi(wc);
      const tabId = rec.info.id;
      lockUiNavigation(wc, {
        open: (u) => this.navigate(tabId, u),
        openInTab: (u, background) => void this.create({ windowId: rec.windowId, url: u, incognito, background: background || !this.focusLinkTabs() }),
      });
    } else {
      lockTabNavigation(wc, (u, background) => this.create({ windowId: rec.windowId, url: u, incognito, background: background || !this.focusLinkTabs() }), {
        icon: appIconPath(),
        external: (u) => this.openExternal(u, rec.windowId, wc),
      });
    }
    this.watch(rec);
    for (const hook of internalUrl === null ? this.viewHooks : this.internalViewHooks) hook(wc, rec.info);
    if (internalUrl !== null) {
      void wc.loadURL(internalUrl);
    } else {
      const ctx = {
        tabId: rec.info.id,
        incognito,
        get windowId(): string {
          return rec.windowId;
        },
      };
      rec.settling = true;
      void wc
        .loadURL("about:blank")
        .then(() => this.scripts.install(wc, ctx))
        .catch((e) => console.error("could not install page scripts:", e))
        .then(() => {
          if (rec.view.webContents !== wc) return;
          rec.settling = false;
          const target = rec.pendingUrl ?? address;
          rec.pendingUrl = undefined;
          if (wc.isDestroyed()) return;
          wc.once("did-stop-loading", () => {
            if (wc.isDestroyed()) return;
            const history = wc.navigationHistory;
            if (history.length() > 1 && history.getEntryAtIndex(0)?.url === "about:blank") history.removeEntryAtIndex(0);
            this.emit("navState", rec.info.id, rec.windowId, { back: history.canGoBack() || rec.trail.canBack, forward: history.canGoForward() || rec.trail.canForward });
          });
          void wc.loadURL(target);
        });
    }
    return rec;
  }

  private swapView(rec: TabRecord, url: string): void {
    const win = this.windows.get(rec.windowId);
    if (!win) return;
    const wasActive = this.active.get(win.id) === rec.info.id;
    const old = rec.view;
    const before = { url: rec.info.url, title: rec.info.title, internal: rec.internal };
    const inSplit = win.hasPane(old);
    if (!inSplit) win.release(old);
    try {
      this.build(win, url, rec.info.incognito, rec);
      if (inSplit) win.replacePane(old, rec.view);
    } catch (e) {
      const made = rec.view;
      rec.view = old;
      if (made !== old && !made.webContents.isDestroyed()) made.webContents.close();
      rec.info.url = before.url;
      rec.info.title = before.title;
      rec.internal = before.internal;
      rec.settling = false;
      if (wasActive) this.activate(rec.info.id);
      throw e;
    }
    old.webContents.close();
    if (wasActive) this.activate(rec.info.id);
  }

  private watch(rec: TabRecord): void {
    const wc = rec.view.webContents;
    const push = () => this.emit("updated", rec.info, rec.windowId);
    const navState = () => {
      if (wc.isDestroyed()) return;
      const h = wc.navigationHistory;
      this.emit("navState", rec.info.id, rec.windowId, { back: h.canGoBack() || rec.trail.canBack, forward: h.canGoForward() || rec.trail.canForward });
    };
    const addressOf = (url: string) => errorPageTarget(url)?.url ?? internalAddressOf(url) ?? url;
    const stale = () => rec.suspended || rec.view.webContents !== wc;
    const moved = (url: string, inPage: boolean) => {
      if (rec.settling || stale()) return;
      rec.info.url = addressOf(url);
      if (!inPage) {
        rec.info.title = hostnameOrUrl(rec.info.url);
        rec.editableTop = false;
        rec.editableFrames = 0;
        if (rec.fresh) rec.fresh = false;
        else if (!wc.navigationHistory.canGoForward()) rec.trail.dropForward();
      }
      push();
      if (errorPageTarget(url)) return navState();
      this.emit("navigated", rec.info, rec.windowId, { inPage });
      navState();
    };
    wc.on("focus", () => this.emit("pageFocused", rec.windowId, rec.info.id));
    wc.on("enter-html-full-screen", () => this.windows.get(rec.windowId)?.setPageFullscreen(rec.info.id, true));
    wc.on("leave-html-full-screen", () => this.windows.get(rec.windowId)?.setPageFullscreen(rec.info.id, false));
    wc.once("destroyed", () => {
      this.windows.get(rec.windowId)?.setPageFullscreen(rec.info.id, false);
      if (this.tabs.get(rec.info.id) === rec && !rec.suspended && rec.view.webContents === wc) {
        this.windows.get(rec.windowId)?.send("tab-close-requested", { id: rec.info.id });
      }
    });
    wc.on("before-input-event", (event, input) => {
      if (rec.editableTop || rec.editableFrames) {
        const kind = typingKindFor(input);
        if (kind && (!input.isAutoRepeat || kind === "back")) this.windows.get(rec.windowId)?.send("typing-sound", { kind });
      }
      const hit = pageKeyFor(input, this.ownedKeys);
      if (!hit) return;
      if (hit.swallow) event.preventDefault();
      if (input.isAutoRepeat) return;
      this.windows.get(rec.windowId)?.send("page-key", { tabId: rec.info.id, key: hit.key });
    });
    wc.on("did-start-loading", () => {
      if (!rec.settling && !stale()) this.emit("loading", rec.info.id, rec.windowId, true);
    });
    wc.on("did-stop-loading", () => {
      if (rec.settling || stale()) return;
      this.emit("loading", rec.info.id, rec.windowId, false);
      navState();
    });
    wc.on("page-title-updated", (_e, title) => {
      if (rec.settling || stale() || title.trim() === "") return;
      rec.info.title = title;
      push();
      if (errorPageTarget(wc.getURL())) return;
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
