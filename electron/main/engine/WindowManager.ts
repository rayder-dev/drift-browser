import { BaseWindow, WebContentsView, type WebContents } from "electron";
import { randomUUID } from "node:crypto";
import { EVENT_CHANNEL } from "../../shared/ipc";
import type { SessionKey } from "./SessionManager";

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

  constructor(chrome: WebContentsView, opts: { title: string; width: number; height: number }) {
    this.chrome = chrome;
    this.base = new BaseWindow({ title: opts.title, width: opts.width, height: opts.height });
    this.base.contentView.addChildView(chrome);
    this.base.on("resize", () => this.layout());
    this.layout();
  }

  /** Puts `view` on screen in place of the current one (null hides the current one). */
  show(view: WebContentsView | null): void {
    if (this.shown === view) return;
    if (this.shown) this.base.contentView.removeChildView(this.shown);
    this.shown = view;
    if (view) this.base.contentView.addChildView(view);
    this.layout();
  }

  /** Drops `view` from the window if it is the one on screen. */
  release(view: WebContentsView): void {
    if (this.shown === view) this.show(null);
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

  /** The window whose chrome view is `wc`. */
  ofChrome(wc: WebContents): DriftWindow | undefined {
    return this.all().find((w) => w.chrome.webContents === wc);
  }
}
