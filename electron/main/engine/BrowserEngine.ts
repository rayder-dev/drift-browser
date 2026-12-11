import { WebContentsView, ipcMain, webContents, type WebContents } from "electron";
import { EVENT_CHANNEL } from "../../shared/ipc";
import { CommandRegistry } from "../ipc/registry";
import { registerAppProtocol } from "../app-protocol";
import { lockUiNavigation } from "../security";
import { OverlayManager } from "./OverlayManager";
import { PageScripts } from "./PageScripts";
import { RequestPipeline } from "./RequestPipeline";
import { SessionManager } from "./SessionManager";
import { TabManager } from "./TabManager";
import { DriftWindow, WindowManager, type Insets } from "./WindowManager";

export function overlayLabel(windowLabel: string): string {
  return windowLabel === "main" ? "overlay" : `overlay-${windowLabel}`;
}

export interface CreateWindowOptions {
  incognito?: boolean;
  startUrl?: string;
  bounds?: { x?: number; y?: number; width?: number; height?: number };
  beforeLoad?: (win: DriftWindow) => void;
}

export interface EngineConfig {
  distDir: string;
  uiPreload: string;
}

export class BrowserEngine {
  readonly sessions = new SessionManager();
  readonly windows = new WindowManager();
  readonly commands = new CommandRegistry();
  readonly scripts = new PageScripts();
  readonly requests = new RequestPipeline();
  readonly tabs: TabManager;
  readonly overlays: OverlayManager;
  private readonly uiContents = new Set<number>();

  constructor(private readonly cfg: EngineConfig) {
    this.sessions.onSessionCreated((ses) => registerAppProtocol(ses, cfg.distDir));
    this.sessions.onSessionCreated((ses) => this.requests.attach(ses));
    this.tabs = new TabManager(this.windows, this.sessions, cfg.uiPreload, (wc) => this.registerUi(wc), this.scripts);
    this.windows.onClosed((win) => {
      this.tabs.closeAllIn(win.id);
      for (const wc of [win.chrome.webContents, win.overlay?.webContents]) {
        if (wc && !wc.isDestroyed()) wc.close();
      }
      win.disposeCorner();
      const key = win.privateKey;
      if (key && !this.windows.all().some((w) => w.id !== win.id && w.privateKey !== null && this.sessions.partitionOf(w.privateKey) === this.sessions.partitionOf(key))) {
        void this.sessions.dispose(key);
      }
    });
    this.overlays = new OverlayManager(this.sessions, cfg.uiPreload, (wc) => this.registerUi(wc));
    this.tabs.on("pageFocused", (windowId, tabId) => this.windows.get(windowId)?.send("tab-page-focused", { id: tabId }));
    this.tabs.on("pageFocused", (windowId) => {
      const win = this.windows.get(windowId);
      if (win) this.overlays.dismissOnPageClick(win);
    });
    this.commands.install((wc) => this.uiContents.has(wc.id));
    ipcMain.on("drift:label", (e) => {
      e.returnValue = this.uiContents.has(e.sender.id) ? this.labelOf(e.sender) : "unknown";
    });
    ipcMain.on("drift:window-label", (e) => {
      e.returnValue = this.uiContents.has(e.sender.id) ? (this.windowOf(e.sender)?.label ?? "main") : "unknown";
    });
    const to = (windowId: string, event: string, payload: unknown) => this.windows.get(windowId)?.send(event, payload);
    this.tabs.on("created", (tab, w, background) => to(w, "tab-created", { ...tab, background }));
    this.tabs.on("updated", (tab, w) => to(w, "tab-updated", { id: tab.id, url: tab.url, title: tab.title }));
    this.tabs.on("loading", (id, w, loading) => to(w, "tab-loading", { id, loading }));
    this.tabs.on("favicon", (id, w, url) => to(w, "tab-favicon", { id, url }));
    this.tabs.on("navState", (id, w, s) => to(w, "tab-nav-state", { id, ...s }));
    this.tabs.on("suspended", (id, w) => to(w, "tab-suspended", { id }));
    this.tabs.on("resumed", (id, w) => to(w, "tab-resumed", { id }));
  }

  registerUi(wc: WebContents): void {
    const id = wc.id;
    this.uiContents.add(id);
    wc.once("destroyed", () => this.uiContents.delete(id));
  }

  isUi(wc: WebContents): boolean {
    return this.uiContents.has(wc.id);
  }

  windowOf(wc: WebContents): DriftWindow | undefined {
    const chrome = this.windows.ofChrome(wc) ?? this.windows.ofOverlay(wc);
    if (chrome) return chrome;
    const tab = this.tabs.tabOf(wc);
    return tab ? this.windows.get(tab.windowId) : undefined;
  }

  labelOf(wc: WebContents): string {
    const chrome = this.windows.ofChrome(wc);
    if (chrome) return chrome.label;
    const owner = this.windows.ofOverlay(wc);
    if (owner) return overlayLabel(owner.label);
    const tab = this.tabs.tabOf(wc);
    return tab ? `tab-${tab.id}` : "unknown";
  }

  emitTo(label: string, event: string, payload: unknown): void {
    const win = this.windows.byLabel(label);
    if (win) return win.send(event, payload);
    const owner = this.windows.all().find((w) => overlayLabel(w.label) === label);
    if (owner?.overlay && !owner.overlay.webContents.isDestroyed()) return owner.overlay.webContents.send(EVENT_CHANNEL, { event, payload });
    const id = label.startsWith("tab-") ? label.slice(4) : null;
    const wc = id ? this.tabs.webContentsOf(id) : undefined;
    if (wc && !wc.isDestroyed()) wc.send(EVENT_CHANNEL, { event, payload });
  }

  broadcast(event: string, payload: unknown): void {
    for (const id of this.uiContents) {
      const wc = webContents.fromId(id);
      if (wc && !wc.isDestroyed()) wc.send(EVENT_CHANNEL, { event, payload });
    }
  }

  insets: (win: DriftWindow) => Insets = () => ({ top: 124, left: 0, right: 0, bottom: 0 });

  relayout(): void {
    for (const win of this.windows.all()) win.setInsets(this.insets(win));
  }

  async createWindow(opts: CreateWindowOptions = {}): Promise<DriftWindow> {
    const chrome = new WebContentsView({
      webPreferences: {
        session: this.sessions.get({ kind: "regular" }),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        preload: this.cfg.uiPreload,
      },
    });
    this.registerUi(chrome.webContents);
    lockUiNavigation(chrome.webContents);
    const win = new DriftWindow(this.windows.nextLabel(), chrome, { title: "Drift", width: 1200, height: 800, ...opts.bounds });
    win.incognito = opts.incognito === true;
    win.startUrl = opts.startUrl ?? null;
    win.setInsets(this.insets(win));
    this.windows.add(win);
    opts.beforeLoad?.(win);
    await chrome.webContents.loadURL("drift-app://app/index.html");
    return win;
  }
}
