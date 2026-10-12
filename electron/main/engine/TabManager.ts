import { WebContentsView, type WebContents } from "electron";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import type { TabInfo } from "../../shared/ipc";
import { NEW_TAB_URL, internalAddressOf, resolveInternalPage } from "../../shared/internalPages";
import { isAllowedTabUrl, lockTabNavigation, lockUiNavigation } from "../security";
import type { SessionKey, SessionManager } from "./SessionManager";
import type { DriftWindow, WindowManager } from "./WindowManager";

interface TabRecord {
  info: TabInfo;
  windowId: string;
  view: WebContentsView;
  /** A browser page (gets the UI preload) as opposed to web content (gets none). */
  internal: boolean;
}

export type TabManagerEvents = {
  created: [TabInfo, string];
  closed: [string, string];
  updated: [TabInfo, string];
  activated: [string, string];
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
  ) {
    super();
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

  /** For the extension adapter and the task manager only. */
  webContentsOf(id: string): WebContents | undefined {
    return this.tabs.get(id)?.view.webContents;
  }

  create(opts: CreateTabOptions): TabInfo {
    const win = this.windows.get(opts.windowId);
    if (!win) throw new Error("no such window");
    const address = opts.url?.trim() || NEW_TAB_URL;
    const rec = this.build(win, address, !!opts.incognito);
    this.tabs.set(rec.info.id, rec);
    this.emit("created", rec.info, win.id);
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

  private build(win: DriftWindow, address: string, incognito: boolean): TabRecord {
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
    const info: TabInfo = { id: randomUUID(), url: address, title: "", incognito };
    const rec: TabRecord = { info, windowId: win.id, view, internal };
    if (internal) {
      this.registerUi(wc);
      lockUiNavigation(wc);
    } else {
      lockTabNavigation(wc, (u) => this.create({ windowId: rec.windowId, url: u, incognito }));
    }
    this.watch(rec);
    void wc.loadURL(internalUrl ?? address);
    return rec;
  }

  private swapView(rec: TabRecord, url: string): void {
    const win = this.windows.get(rec.windowId);
    if (!win) return;
    const wasActive = this.active.get(win.id) === rec.info.id;
    const fresh = this.build(win, url, rec.info.incognito);
    win.release(rec.view);
    const old = rec.view;
    rec.view = fresh.view;
    rec.internal = fresh.internal;
    rec.info.url = url;
    rec.info.title = "";
    old.webContents.close();
    if (wasActive) this.activate(rec.info.id);
  }

  private watch(rec: TabRecord): void {
    const wc = rec.view.webContents;
    const push = () => this.emit("updated", rec.info, rec.windowId);
    wc.on("page-title-updated", (_e, title) => {
      rec.info.title = title;
      push();
    });
    wc.on("did-navigate", (_e, url) => {
      rec.info.url = internalAddressOf(url) ?? url;
      push();
    });
    wc.on("did-navigate-in-page", (_e, url) => {
      rec.info.url = internalAddressOf(url) ?? url;
      push();
    });
  }
}
