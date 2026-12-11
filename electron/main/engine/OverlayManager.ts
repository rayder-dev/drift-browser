import { WebContentsView, type WebContents } from "electron";
import { lockUiNavigation } from "../security";
import type { SessionManager } from "./SessionManager";
import type { DriftWindow } from "./WindowManager";

const STAYS_OPEN_ON_PAGE_CLICK = new Set(["find", "permission-prompt"]);

const EDGE = 8;

const TAKES_KEYBOARD = new Set([
  "find", "bookmark-add", "bookmark-folder", "bookmarks-bar-menu", "close-window", "translate", "profiles", "overflow",
  "tab-context", "new-tab-menu", "nav-history", "address-context", "theme", "search-engine", "site-permissions", "qr-code",
  "shortcuts", "feeds", "media",
]);

const FULL_BLEED = new Set(["screenshot-area"]);

export function fitInside(
  win: DriftWindow,
  r: { x: number; y: number; width: number; height: number },
  edge = EDGE,
): { x: number; y: number; width: number; height: number } {
  const { width: ww, height: wh } = win.base.getContentBounds();
  const width = Math.max(1, Math.min(r.width, ww - 2 * edge));
  const height = Math.max(1, Math.min(r.height, wh - 2 * edge));
  const x = Math.max(edge, Math.min(r.x, ww - width - edge));
  const y = Math.max(edge, Math.min(r.y, wh - height - edge));
  return { x, y, width, height };
}

const SIDE_PANELS = new Set(["shortcuts"]);

const edgeFor = (kind: string | null): number => (kind !== null && SIDE_PANELS.has(kind) ? 0 : EDGE);

export class OverlayManager {
  constructor(
    private readonly sessions: SessionManager,
    private readonly uiPreload: string,
    private readonly registerUi: (wc: WebContents) => void,
  ) {}

  private readonly ready = new WeakSet<DriftWindow>();
  private readonly pending = new WeakMap<DriftWindow, { kind: string; payload: unknown }>();

  markReady(win: DriftWindow): void {
    this.ready.add(win);
    const pending = this.pending.get(win);
    this.pending.delete(win);
    if (pending && win.overlayKind === pending.kind) win.sendToOverlay("overlay-opened", { kind: pending.kind, payload: pending.payload });
  }

  ensure(win: DriftWindow): WebContentsView {
    if (win.overlay) return win.overlay;
    const view = new WebContentsView({
      webPreferences: {
        session: this.sessions.get({ kind: "regular" }),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        preload: this.uiPreload,
      },
    });
    view.setBackgroundColor("#00000000");
    view.setVisible(false);
    this.registerUi(view.webContents);
    lockUiNavigation(view.webContents);
    win.overlay = view;
    win.base.contentView.addChildView(view);
    void view.webContents.loadURL("drift-app://app/overlay.html");
    view.webContents.on("render-process-gone", () => {
      this.ready.delete(win);
      this.hide(win);
      if (!view.webContents.isDestroyed()) view.webContents.reload();
    });
    return view;
  }

  show(win: DriftWindow, kind: string, bounds: { left: number; top: number; width: number; height: number }, payload: unknown): void {
    const view = this.ensure(win);
    const wanted = { x: Math.round(bounds.left), y: Math.round(bounds.top), width: Math.max(1, Math.round(bounds.width)), height: Math.max(1, Math.round(bounds.height)) };
    const inside = FULL_BLEED.has(kind) ? wanted : fitInside(win, wanted, edgeFor(kind));
    view.setBounds(inside);
    view.setVisible(true);
    win.overlayKind = kind;
    win.raiseOverlay();
    if (TAKES_KEYBOARD.has(kind) && !view.webContents.isFocused()) {
      if (!this.returnFocus.has(win)) {
        const page = win.visibleViews()[0]?.webContents;
        const back = win.chrome.webContents.isFocused() ? win.chrome.webContents : page && page.isFocused() ? page : null;
        if (back) this.returnFocus.set(win, back);
      }
      view.webContents.focus();
    }
    const opened = { kind, payload: payload ?? null };
    if (this.ready.has(win)) {
      win.sendToBoth("overlay-opened", opened);
    } else {
      win.send("overlay-opened", opened);
      this.pending.set(win, opened);
    }
  }

  resize(win: DriftWindow, size: { width: number; height: number; growLeft?: boolean; top?: number }): void {
    const view = win.overlay;
    if (!view) return;
    const current = view.getBounds();
    const width = size.width <= 0 ? current.width : Math.round(size.width);
    const height = Math.max(1, Math.round(size.height));
    let x = current.x;
    const edge = edgeFor(win.overlayKind);
    if (size.growLeft) x = Math.max(edge, current.x + current.width - width);
    view.setBounds(fitInside(win, { x, y: Math.round(size.top ?? current.y), width, height }, edge));
  }

  private readonly returnFocus = new WeakMap<DriftWindow, WebContents>();

  hide(win: DriftWindow): void {
    const back = this.returnFocus.get(win);
    this.returnFocus.delete(win);
    if (win.overlay && !win.overlay.webContents.isDestroyed() && win.overlay.webContents.isFocused()) {
      const target = back && !back.isDestroyed() ? back : win.visibleViews()[0]?.webContents;
      target?.focus();
    }
    win.overlay?.setVisible(false);
    this.pending.delete(win);
    const wasOpen = win.overlayKind !== null;
    win.overlayKind = null;
    if (wasOpen || win.overlay) win.sendToBoth("overlay-closed", null);
  }

  dismissOnPageClick(win: DriftWindow): void {
    if (win.overlayKind !== null && !STAYS_OPEN_ON_PAGE_CLICK.has(win.overlayKind)) this.hide(win);
  }
}
