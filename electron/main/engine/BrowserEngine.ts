import { WebContentsView, webContents, type WebContents } from "electron";
import { EVENT_CHANNEL } from "../../shared/ipc";
import { CommandRegistry } from "../ipc/registry";
import { registerAppProtocol } from "../app-protocol";
import { lockUiNavigation } from "../security";
import { SessionManager } from "./SessionManager";
import { TabManager } from "./TabManager";
import { DriftWindow, WindowManager } from "./WindowManager";

export interface EngineConfig {
  /** Folder with the built UI (Vite output). */
  distDir: string;
  /** Absolute path of the bundled UI preload script. */
  uiPreload: string;
}

/**
 * The object the rest of the main process talks to. It owns the three managers
 * and the command registry; nothing outside `engine/` imports Electron's
 * window, view or session classes.
 */
export class BrowserEngine {
  readonly sessions = new SessionManager();
  readonly windows = new WindowManager();
  readonly commands = new CommandRegistry();
  readonly tabs: TabManager;
  private readonly uiContents = new Set<number>();

  constructor(private readonly cfg: EngineConfig) {
    this.sessions.onSessionCreated((ses) => registerAppProtocol(ses, cfg.distDir));
    this.tabs = new TabManager(this.windows, this.sessions, cfg.uiPreload, (wc) => this.registerUi(wc));
    this.commands.install((wc) => this.uiContents.has(wc.id));
    const to = (windowId: string, event: string, payload: unknown) => this.windows.get(windowId)?.send(event, payload);
    this.tabs.on("created", (tab, w) => to(w, "tab-created", tab));
    this.tabs.on("updated", (tab, w) => to(w, "tab-updated", tab));
    this.tabs.on("closed", (id, w) => to(w, "tab-closed", { id }));
    this.tabs.on("activated", (id, w) => to(w, "tab-activated", { id }));
  }

  /** Marks a webContents as one of the browser's own UI pages (allowed to call commands). */
  registerUi(wc: WebContents): void {
    const id = wc.id;
    this.uiContents.add(id);
    wc.once("destroyed", () => this.uiContents.delete(id));
  }

  isUi(wc: WebContents): boolean {
    return this.uiContents.has(wc.id);
  }

  /** Sends an event to every open browser page (chrome views and internal pages). */
  broadcast(event: string, payload: unknown): void {
    for (const id of this.uiContents) {
      const wc = webContents.fromId(id);
      if (wc && !wc.isDestroyed()) wc.send(EVENT_CHANNEL, { event, payload });
    }
  }

  async createWindow(): Promise<DriftWindow> {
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
    const win = new DriftWindow(chrome, { title: "Drift", width: 1200, height: 800 });
    this.windows.add(win);
    await chrome.webContents.loadURL("drift-app://app/index.html");
    return win;
  }
}
