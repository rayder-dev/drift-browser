import { WebContentsView, type WebContents } from "electron";
import { lockUiNavigation } from "../security";
import type { SessionManager } from "./SessionManager";
import type { DriftWindow } from "./WindowManager";

/** What stays open when the page is clicked: a find bar and a permission prompt are answered, not dismissed. */
const STAYS_OPEN_ON_PAGE_CLICK = new Set(["find", "permission-prompt"]);

/**
 * The floating layer over a window's page: one transparent view per window that the UI shows
 * menus, the address suggestions and prompts in, because a page's own view cannot be drawn over.
 * Port of show_overlay / resize_overlay / hide_overlay in src-tauri/src/commands/tabs.rs.
 */
export class OverlayManager {
  constructor(
    private readonly sessions: SessionManager,
    private readonly uiPreload: string,
    private readonly registerUi: (wc: WebContents) => void,
  ) {}

  /** The overlay view of `win`, created hidden the first time it is needed. */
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
    return view;
  }

  show(win: DriftWindow, kind: string, bounds: { left: number; top: number; width: number; height: number }, payload: unknown): void {
    const view = this.ensure(win);
    view.setBounds({ x: Math.round(bounds.left), y: Math.round(bounds.top), width: Math.max(1, Math.round(bounds.width)), height: Math.max(1, Math.round(bounds.height)) });
    view.setVisible(true);
    win.overlayKind = kind;
    win.raiseOverlay();
    win.sendToBoth("overlay-opened", { kind, payload: payload ?? null });
  }

  /**
   * Resizes the open overlay. A width of 0 keeps the current one. `growLeft` keeps the right edge
   * where it is. A panel that would run past the bottom of the window moves up instead of being cut off.
   */
  resize(win: DriftWindow, size: { width: number; height: number; growLeft?: boolean; top?: number }): void {
    const view = win.overlay;
    if (!view) return;
    const current = view.getBounds();
    const width = size.width <= 0 ? current.width : Math.round(size.width);
    const height = Math.max(1, Math.round(size.height));
    let x = current.x;
    if (size.growLeft) x = Math.max(8, current.x + current.width - width);
    let y = Math.round(size.top ?? current.y);
    const windowHeight = win.base.getContentBounds().height;
    if (y + height > windowHeight - 8) y = Math.max(8, windowHeight - height - 8);
    view.setBounds({ x, y, width, height });
  }

  hide(win: DriftWindow): void {
    win.overlay?.setVisible(false);
    const wasOpen = win.overlayKind !== null;
    win.overlayKind = null;
    if (wasOpen || win.overlay) win.sendToBoth("overlay-closed", null);
  }

  /** The page was clicked: close what is open, except what must be answered. */
  dismissOnPageClick(win: DriftWindow): void {
    if (win.overlayKind !== null && !STAYS_OPEN_ON_PAGE_CLICK.has(win.overlayKind)) this.hide(win);
  }
}
