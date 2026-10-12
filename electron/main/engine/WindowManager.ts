import { BaseWindow, WebContentsView, type WebContents } from "electron";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { EVENT_CHANNEL } from "../../shared/ipc";
import type { SessionKey } from "./SessionManager";

/** The browser's own icon for its windows and its taskbar button (the .ico on Windows, a picture elsewhere). */
export function appIconPath(): string {
  return path.join(__dirname, "assets", "icons", process.platform === "win32" ? "drift.ico" : "drift-256.png");
}

export interface Insets {
  top: number;
  left: number;
  right: number;
  bottom: number;
}

/**
 * One browser window: a native `BaseWindow`, the chrome view (the React UI,
 * full size, bottom layer) and at most one visible tab view on top of it,
 * placed inside the content insets. Tab views are only ever added or removed
 * through TabManager; nothing else touches `contentView`.
 */
export class DriftWindow {
  readonly id = randomUUID();
  readonly base: BaseWindow;
  readonly chrome: WebContentsView;
  insets: Insets = { top: 82, left: 0, right: 0, bottom: 0 };
  /** Session shared by this window's private tabs; created on first use. */
  privateKey: SessionKey | null = null;
  private shown: WebContentsView | null = null;
  /** Set once the window is really being closed, so the close handler lets it through. */
  private forceClose = false;
  private visible = false;

  /** A private window: every tab opened in it is private. */
  incognito = false;
  /** For a window opened from a link: the page its first tab opens. */
  startUrl: string | null = null;

  /** `label` is what the UI calls this window: "main" for the first, "win-N" for the rest. */
  constructor(
    readonly label: string,
    chrome: WebContentsView,
    opts: { title: string; width: number; height: number; x?: number; y?: number },
  ) {
    this.chrome = chrome;
    // Hidden until the UI says it has drawn itself (`chrome_ready`), so there is no blank flash.
    // No system frame: the UI draws its own title bar and window buttons. The background shows
    // for the instant before the page paints, so it is the UI's own dark colour, not white.
    this.base = new BaseWindow({
      title: opts.title,
      width: opts.width,
      height: opts.height,
      // The two-column menus need about this much; narrower and they would be cut off at the edge.
      minWidth: 560,
      minHeight: 400,
      icon: appIconPath(),
      ...(opts.x !== undefined && opts.y !== undefined ? { x: opts.x, y: opts.y } : {}),
      show: false,
      frame: false,
      backgroundColor: "#16171b",
    });
    this.base.contentView.addChildView(chrome);
    this.base.on("resize", () => {
      this.layout();
      this.send("window-resized", null);
    });
    this.base.on("maximize", () => this.send("window-resized", null));
    this.base.on("unmaximize", () => this.send("window-resized", null));
    // Closing is the page's decision: it saves the open tabs and then asks to be destroyed.
    this.base.on("close", (e) => {
      if (this.forceClose) return;
      e.preventDefault();
      this.send("window-close-requested", null);
      // If the page never answers (it crashed, or has not loaded), the window must still close.
      setTimeout(() => this.destroy(), 5000).unref();
    });
    this.layout();
    // The same safeguard for showing: a UI that never reports ready must not leave no window at all.
    setTimeout(() => this.reveal(), 4000).unref();
    this.base.once("closed", () => (this.visible = false));
  }

  /** Makes the window itself visible; only the first call does anything. */
  reveal(): void {
    if (this.visible || this.base.isDestroyed()) return;
    this.visible = true;
    this.base.show();
  }

  /** Closes the window for good, without asking the page again. */
  destroy(): void {
    if (this.base.isDestroyed()) return;
    this.forceClose = true;
    this.base.close();
  }

  /** The floating layer for menus and suggestions (overlay.html); hidden until something opens in it. */
  overlay: WebContentsView | null = null;
  /** What is open in the overlay ("tab-menu", "suggestions", "find"…), or null when it is hidden. */
  overlayKind: string | null = null;

  /** Split view: several pages side by side, each in its own fraction (0-1) of the page area. */
  private split: { view: WebContentsView; left: number; top: number; width: number; height: number }[] = [];

  get isSplit(): boolean {
    return this.split.length > 0;
  }

  /** Shows `panes` side by side in place of whatever page is on screen. */
  showSplit(panes: { view: WebContentsView; left: number; top: number; width: number; height: number }[]): void {
    this.show(null);
    this.clearSplit();
    this.split = panes;
    for (const p of panes) this.base.contentView.addChildView(p.view);
    this.layout();
    this.raiseOverlay();
  }

  /** Leaves split view; the caller puts a single page back. */
  clearSplit(): void {
    for (const p of this.split) this.base.contentView.removeChildView(p.view);
    this.split = [];
  }

  /** Puts `view` on screen in place of the current one (null hides the current one). */
  show(view: WebContentsView | null): void {
    if (this.split.length > 0 && view !== null) this.clearSplit();
    if (this.shown === view) return;
    if (this.shown) this.base.contentView.removeChildView(this.shown);
    this.shown = view;
    if (view) this.base.contentView.addChildView(view);
    this.layout();
    this.raiseOverlay();
  }

  /** Where the page on screen is inside the window (what a position inside the page is relative to). */
  pageBounds(): { x: number; y: number; width: number; height: number } {
    return this.shown ? this.shown.getBounds() : { x: this.insets.left, y: this.insets.top, width: 0, height: 0 };
  }

  /** Keeps an open overlay above whatever page was just put on screen. */
  raiseOverlay(): void {
    if (!this.overlay || this.overlayKind === null) return;
    this.base.contentView.removeChildView(this.overlay);
    this.base.contentView.addChildView(this.overlay);
  }

  /** Sends an event to the window's chrome and to its overlay. */
  sendToBoth(event: string, payload: unknown): void {
    this.send(event, payload);
    if (this.overlay && !this.overlay.webContents.isDestroyed()) this.overlay.webContents.send(EVENT_CHANNEL, { event, payload });
  }

  /** Drops `view` from the window if it is the one on screen. */
  release(view: WebContentsView): void {
    if (this.shown === view) this.show(null);
    const pane = this.split.findIndex((p) => p.view === view);
    if (pane >= 0) {
      this.base.contentView.removeChildView(view);
      this.split.splice(pane, 1);
    }
  }

  layout(): void {
    const { width, height } = this.base.getContentBounds();
    this.chrome.setBounds({ x: 0, y: 0, width, height });
    if (this.shown) {
      const { top, left, right, bottom } = this.insets;
      this.shown.setBounds({
        x: left,
        y: top,
        width: Math.max(0, width - left - right),
        height: Math.max(0, height - top - bottom),
      });
    }
    if (this.split.length > 0) {
      const { top, left, right, bottom } = this.insets;
      const w = Math.max(0, width - left - right);
      const h = Math.max(0, height - top - bottom);
      for (const p of this.split) {
        p.view.setBounds({ x: Math.round(left + p.left * w), y: Math.round(top + p.top * h), width: Math.round(p.width * w), height: Math.round(p.height * h) });
      }
    }
  }

  setInsets(insets: Insets): void {
    this.insets = insets;
    this.layout();
  }

  send(event: string, payload: unknown): void {
    if (!this.chrome.webContents.isDestroyed()) this.chrome.webContents.send(EVENT_CHANNEL, { event, payload });
  }
}

export class WindowManager {
  private readonly windows = new Map<string, DriftWindow>();
  private opened = 0;

  /** "main" for the first window of the run, "win-2", "win-3"... for the ones after it. */
  nextLabel(): string {
    this.opened++;
    return this.opened === 1 ? "main" : `win-${this.opened}`;
  }

  byLabel(label: string): DriftWindow | undefined {
    return this.all().find((w) => w.label === label);
  }

  add(win: DriftWindow): void {
    this.windows.set(win.id, win);
    win.base.on("closed", () => this.windows.delete(win.id));
  }

  get(id: string): DriftWindow | undefined {
    return this.windows.get(id);
  }

  all(): DriftWindow[] {
    return [...this.windows.values()];
  }

  /** The window whose overlay is `wc`. */
  ofOverlay(wc: WebContents): DriftWindow | undefined {
    return this.all().find((w) => w.overlay?.webContents === wc);
  }

  /** The window whose chrome view is `wc`. */
  ofChrome(wc: WebContents): DriftWindow | undefined {
    return this.all().find((w) => w.chrome.webContents === wc);
  }
}
