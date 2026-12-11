import { BaseWindow, WebContentsView, type WebContents } from "electron";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { EVENT_CHANNEL } from "../../shared/ipc";
import { GenieEffect } from "./Genie";
import { DEFAULT_CORNER_COLOR, cornerScript, isCornerColor } from "./pageCorners";
import type { SessionKey } from "./SessionManager";

export function appIconPath(): string {
  return path.join(__dirname, "assets", "icons", process.platform === "win32" ? "drift.ico" : "drift-256.png");
}

export interface Insets {
  top: number;
  left: number;
  right: number;
  bottom: number;
  radius?: number;
  pushRadius?: number;
  layout?: "horizontal" | "vertical" | "folded";
}

const PARKED_OFFSET = -30000;

export class DriftWindow {
  readonly id = randomUUID();
  readonly base: BaseWindow;
  readonly chrome: WebContentsView;
  insets: Insets = { top: 82, left: 0, right: 0, bottom: 0 };
  privateKey: SessionKey | null = null;
  private shown: WebContentsView | null = null;
  private forceClose = false;
  private visible = false;
  readonly genie: GenieEffect;

  incognito = false;
  startUrl: string | null = null;

  constructor(
    readonly label: string,
    chrome: WebContentsView,
    opts: { title: string; width: number; height: number; x?: number; y?: number },
  ) {
    this.chrome = chrome;
    this.base = new BaseWindow({
      title: opts.title,
      width: opts.width,
      height: opts.height,
      minWidth: 560,
      minHeight: 400,
      icon: appIconPath(),
      ...(opts.x !== undefined && opts.y !== undefined ? { x: opts.x, y: opts.y } : {}),
      show: false,
      frame: false,
      backgroundColor: "#16171b",
    });
    this.base.contentView.addChildView(chrome);
    chrome.setBackgroundColor("#00000000");
    chrome.webContents.setBackgroundThrottling(false);
    this.base.on("resize", () => {
      this.layout();
      this.send("window-resized", null);
    });
    this.base.on("maximize", () => this.send("window-resized", null));
    this.base.on("unmaximize", () => this.send("window-resized", null));
    this.base.on("close", (e) => {
      if (this.forceClose) return;
      e.preventDefault();
      this.send("window-close-requested", null);
      if (this.closeTimer) clearTimeout(this.closeTimer);
      this.closeTimer = setTimeout(() => this.destroy(), 5000);
      this.closeTimer.unref();
    });
    const crashes: number[] = [];
    chrome.webContents.on("render-process-gone", () => {
      if (this.closeTimer) return this.destroy();
      const now = Date.now();
      crashes.push(now);
      while (crashes.length > 0 && now - crashes[0] > 30_000) crashes.shift();
      if (crashes.length <= 3 && !chrome.webContents.isDestroyed()) chrome.webContents.reload();
    });
    this.layout();
    this.genie = new GenieEffect(this);
    setTimeout(() => this.reveal(), 4000).unref();
    this.base.once("closed", () => (this.visible = false));
  }

  get revealed(): boolean {
    return this.visible;
  }

  reveal(): void {
    if (this.visible || this.base.isDestroyed()) return;
    this.visible = true;
    this.base.show();
    if (!this.chrome.webContents.isDestroyed()) this.chrome.webContents.setBackgroundThrottling(true);
  }

  private closeTimer: ReturnType<typeof setTimeout> | null = null;

  acknowledgeClose(): void {
    if (this.closeTimer) clearTimeout(this.closeTimer);
    this.closeTimer = null;
  }

  destroy(): void {
    if (this.base.isDestroyed()) return;
    this.acknowledgeClose();
    this.forceClose = true;
    this.base.close();
  }

  overlay: WebContentsView | null = null;
  overlayKind: string | null = null;

  private split: { view: WebContentsView; left: number; top: number; width: number; height: number }[] = [];

  get isSplit(): boolean {
    return this.split.length > 0;
  }

  visibleViews(): WebContentsView[] {
    const { width } = this.base.getContentBounds();
    const views = this.shown ? [this.shown] : this.split.map((p) => p.view);
    return views.filter((v) => {
      const b = v.getBounds();
      return v.getVisible() && b.width > 0 && b.height > 0 && b.x + b.width > 0 && b.x < width;
    });
  }

  private parked = false;

  setParked(parked: boolean): void {
    if (this.parked === parked) return;
    this.parked = parked;
    this.layout();
  }

  hasPane(view: WebContentsView): boolean {
    return this.split.some((p) => p.view === view);
  }

  showSplit(panes: { view: WebContentsView; left: number; top: number; width: number; height: number }[]): void {
    const same = this.shown === null && this.split.length === panes.length && panes.every((p) => this.hasPane(p.view));
    if (same) {
      this.split = panes;
      this.layout();
      return;
    }
    this.show(null);
    this.clearSplit();
    this.split = panes;
    for (const p of panes) this.base.contentView.addChildView(p.view);
    this.layout();
    this.keepChromeRaised();
    this.raiseCorner();
    this.raiseOverlay();
  }

  clearSplit(): void {
    for (const p of this.split) this.base.contentView.removeChildView(p.view);
    this.split = [];
  }

  show(view: WebContentsView | null): void {
    if (this.split.length > 0 && view !== null) this.clearSplit();
    if (this.shown === view) return;
    if (this.shown) this.base.contentView.removeChildView(this.shown);
    this.shown = view;
    if (view) this.base.contentView.addChildView(view);
    this.layout();
    this.keepChromeRaised();
    this.raiseCorner();
    this.raiseOverlay();
  }

  pageBounds(): { x: number; y: number; width: number; height: number } {
    if (this.shown) return this.shown.getBounds();
    if (this.split.length > 0) {
      const { width, height } = this.base.getContentBounds();
      const { top, left, right, bottom } = this.insets;
      return { x: left, y: top, width: Math.max(0, width - left - right), height: Math.max(0, height - top - bottom) };
    }
    return { x: this.insets.left, y: this.insets.top, width: 0, height: 0 };
  }

  private cornerView: WebContentsView | null = null;
  private cornerReady = false;
  private cornerShape = { radius: 0, color: "" };
  private cornerColor = DEFAULT_CORNER_COLOR;
  private cornerWanted = 0;

  private placeCorner(radius: number): void {
    if (radius <= 0 || this.base.isDestroyed()) {
      this.cornerView?.setVisible(false);
      return;
    }
    if (!this.cornerView) {
      const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
      view.setBackgroundColor("#00000000");
      this.cornerView = view;
      this.base.contentView.addChildView(view);
      view.webContents.once("did-finish-load", () => {
        this.cornerReady = true;
        this.cornerShape = { radius: 0, color: "" };
        this.paintCorner();
      });
      void view.webContents.loadURL("about:blank").catch(() => {});
    }
    const left = this.pageLeft() + this.railOffset;
    this.cornerView.setBounds({ x: left, y: this.pageTop(), width: radius, height: radius });
    this.cornerView.setVisible(true);
    this.cornerWanted = radius;
    this.paintCorner();
  }

  private paintCorner(): void {
    const view = this.cornerView;
    const radius = this.cornerWanted;
    if (!view || !this.cornerReady || radius <= 0 || view.webContents.isDestroyed()) return;
    if (this.cornerShape.radius === radius && this.cornerShape.color === this.cornerColor) return;
    this.cornerShape = { radius, color: this.cornerColor };
    void view.webContents.executeJavaScript(cornerScript(radius, this.cornerColor)).catch(() => {});
  }

  private raiseCorner(): void {
    if (!this.cornerView || this.base.isDestroyed()) return;
    this.base.contentView.removeChildView(this.cornerView);
    this.base.contentView.addChildView(this.cornerView);
  }

  refreshCornerColor(color: string): void {
    const value = color.trim();
    if (!isCornerColor(value) || value === this.cornerColor) return;
    this.cornerColor = value;
    this.paintCorner();
    if (!this.base.isDestroyed()) this.base.setBackgroundColor(value);
  }

  disposeCorner(): void {
    const view = this.cornerView;
    this.cornerView = null;
    if (view && !view.webContents.isDestroyed()) view.webContents.close();
  }

  private chromeRaised = false;

  setChromeRaised(raised: boolean): void {
    if (raised === this.chromeRaised || this.base.isDestroyed()) return;
    this.chromeRaised = raised;
    if (raised) {
      this.base.contentView.addChildView(this.chrome);
      this.raiseCorner();
      this.raiseOverlay();
      if (!this.chrome.webContents.isDestroyed()) this.chrome.webContents.focus();
    } else {
      this.base.contentView.addChildView(this.chrome, 0);
    }
  }

  private keepChromeRaised(): void {
    if (!this.chromeRaised || this.base.isDestroyed()) return;
    this.base.contentView.addChildView(this.chrome);
  }

  raiseOverlay(): void {
    if (!this.overlay || this.overlayKind === null) return;
    this.base.contentView.removeChildView(this.overlay);
    this.base.contentView.addChildView(this.overlay);
  }

  sendToOverlay(event: string, payload: unknown): void {
    if (this.overlay && !this.overlay.webContents.isDestroyed()) this.overlay.webContents.send(EVENT_CHANNEL, { event, payload });
  }

  sendToBoth(event: string, payload: unknown): void {
    this.send(event, payload);
    if (this.overlay && !this.overlay.webContents.isDestroyed()) this.overlay.webContents.send(EVENT_CHANNEL, { event, payload });
  }

  replacePane(old: WebContentsView, next: WebContentsView): boolean {
    const pane = this.split.find((p) => p.view === old);
    if (!pane) return false;
    this.base.contentView.removeChildView(old);
    pane.view = next;
    this.base.contentView.addChildView(next);
    this.layout();
    this.keepChromeRaised();
    this.raiseCorner();
    this.raiseOverlay();
    return true;
  }

  get pageFullscreenTab(): string | null {
    return this.fullscreenTab;
  }

  release(view: WebContentsView): void {
    if (this.shown === view) this.show(null);
    const pane = this.split.findIndex((p) => p.view === view);
    if (pane >= 0) {
      this.base.contentView.removeChildView(view);
      this.split.splice(pane, 1);
    }
  }

  private contentPush = 0;

  private barShown = false;

  private railExpanded = false;
  static readonly RAIL_EXTRA = 180;

  setRailExpanded(expanded: boolean): void {
    if (expanded === this.railExpanded) return;
    this.railExpanded = expanded;
    this.slideRail(expanded ? DriftWindow.RAIL_EXTRA : 0);
  }

  private railOffset = 0;
  private railTimer: ReturnType<typeof setInterval> | null = null;

  private slideRail(target: number): void {
    if (this.railTimer) clearInterval(this.railTimer);
    const from = this.railOffset;
    const start = Date.now();
    const DURATION_MS = 160;
    this.railTimer = setInterval(() => {
      if (this.base.isDestroyed()) {
        if (this.railTimer) clearInterval(this.railTimer);
        this.railTimer = null;
        return;
      }
      const t = Math.min(1, (Date.now() - start) / DURATION_MS);
      this.railOffset = Math.round(from + (target - from) * (1 - Math.pow(1 - t, 3)));
      this.layout();
      if (t >= 1 && this.railTimer) {
        clearInterval(this.railTimer);
        this.railTimer = null;
      }
    }, 16);
    this.railTimer.unref?.();
  }

  setBarShown(shown: boolean): void {
    if (shown === this.barShown) return;
    this.barShown = shown;
    this.layout();
  }

  setContentPush(px: number): void {
    const next = Math.max(0, Math.round(px));
    if (next === this.contentPush) return;
    this.contentPush = next;
    this.layout();
  }

  layout(): void {
    const { width, height } = this.base.getContentBounds();
    this.chrome.setBounds({ x: 0, y: 0, width, height });
    const full = this.fullscreenTab !== null;
    const targetRadius = full ? 0 : Math.max(this.insets.radius ?? 0, this.barShown ? (this.insets.pushRadius ?? 0) : 0);
    const radius =
      this.glideT === null ? targetRadius : Math.round(this.radiusStart + (targetRadius - this.radiusStart) * this.glideT);
    this.shownRadius = radius;
    this.placeCorner(this.shown ? radius : 0);
    const rail = full ? 0 : this.railOffset;
    if (this.shown) {
      const { right, bottom } = full ? { right: 0, bottom: 0 } : this.insets;
      const left = full ? 0 : this.pageLeft();
      const top = full ? 0 : this.pageTop();
      this.shown.setBounds({
        x: left + rail,
        y: top,
        width: Math.max(0, width - left - right - rail),
        height: Math.max(0, height - top - bottom),
      });
    }
    if (this.split.length > 0) {
      const { right, bottom } = full ? { right: 0, bottom: 0 } : this.insets;
      const left = full ? 0 : this.pageLeft();
      const top = full ? 0 : this.pageTop();
      const origin = left + rail;
      const w = Math.max(0, width - origin - right);
      const h = Math.max(0, height - top - bottom);
      for (const p of this.split) {
        const away = this.parked ? PARKED_OFFSET : 0;
        const x0 = Math.round(origin + p.left * w) + away;
        const y0 = Math.round(top + p.top * h);
        const x1 = Math.round(origin + (p.left + p.width) * w) + away;
        const y1 = Math.round(top + (p.top + p.height) * h);
        p.view.setBounds({ x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) });
      }
    }
  }

  private fullscreenTab: string | null = null;
  private fullscreenWasOn = false;

  setPageFullscreen(tabId: string, on: boolean): void {
    if (this.base.isDestroyed()) return;
    if (on) {
      if (this.fullscreenTab === null) this.fullscreenWasOn = this.base.isFullScreen();
      this.fullscreenTab = tabId;
      this.base.setFullScreen(true);
    } else {
      if (this.fullscreenTab !== tabId) return;
      this.fullscreenTab = null;
      if (!this.fullscreenWasOn) this.base.setFullScreen(false);
    }
    this.layout();
    this.send("tab-fullscreen", { id: tabId, fullscreen: on });
  }

  private topGlide = 0;
  private leftGlide = 0;
  private glideT: number | null = null;
  private radiusStart = 0;
  private shownRadius = 0;
  private glideTimer: ReturnType<typeof setInterval> | null = null;
  static readonly TOP_GLIDE_MS = 170;

  private pageTop(): number {
    return this.insets.top + this.contentPush + this.topGlide;
  }

  private pageLeft(): number {
    return this.insets.left + this.leftGlide;
  }

  private stopGlide(): void {
    if (this.glideTimer) clearInterval(this.glideTimer);
    this.glideTimer = null;
    this.topGlide = 0;
    this.leftGlide = 0;
    this.glideT = null;
  }

  private glide(fromTop: number, fromLeft: number, startRadius: number): void {
    if (this.glideTimer) clearInterval(this.glideTimer);
    this.topGlide = fromTop;
    this.leftGlide = fromLeft;
    this.radiusStart = startRadius;
    this.glideT = 0;
    const start = Date.now();
    this.glideTimer = setInterval(() => {
      if (this.base.isDestroyed()) {
        if (this.glideTimer) clearInterval(this.glideTimer);
        this.glideTimer = null;
        return;
      }
      const t = Math.min(1, (Date.now() - start) / DriftWindow.TOP_GLIDE_MS);
      const rest = Math.pow(1 - t, 3);
      this.topGlide = Math.round(fromTop * rest);
      this.leftGlide = Math.round(fromLeft * rest);
      this.glideT = t;
      this.layout();
      if (t >= 1 && this.glideTimer) {
        clearInterval(this.glideTimer);
        this.glideTimer = null;
        this.glideT = null;
      }
    }, 16);
    this.glideTimer.unref?.();
  }

  setInsets(insets: Insets): void {
    const before = this.insets;
    const sameFar = before.right === insets.right && before.bottom === insets.bottom;
    const layoutChanged = before.layout !== undefined && insets.layout !== undefined && before.layout !== insets.layout;
    const topMoved = before.top !== insets.top;
    const leftGlides = layoutChanged && before.left !== insets.left;
    const glides = this.shown !== null && sameFar && (topMoved || leftGlides) && (before.left === insets.left || leftGlides);
    const shownTop = before.top + this.topGlide;
    const shownLeft = before.left + this.leftGlide;
    const startRadius = this.shownRadius;
    this.insets = insets;
    if (glides) {
      this.glide(shownTop - insets.top, leftGlides ? shownLeft - insets.left : 0, startRadius);
      return;
    }
    this.stopGlide();
    this.layout();
  }

  send(event: string, payload: unknown): void {
    if (!this.chrome.webContents.isDestroyed()) this.chrome.webContents.send(EVENT_CHANNEL, { event, payload });
  }
}

export class WindowManager {
  private readonly windows = new Map<string, DriftWindow>();
  private opened = 0;

  nextLabel(): string {
    this.opened++;
    return this.opened === 1 ? "main" : `win-${this.opened}`;
  }

  byLabel(label: string): DriftWindow | undefined {
    return this.all().find((w) => w.label === label);
  }

  private readonly closedHooks: ((win: DriftWindow) => void)[] = [];

  onClosed(fn: (win: DriftWindow) => void): void {
    this.closedHooks.push(fn);
  }

  private readonly addedHooks: ((win: DriftWindow) => void)[] = [];

  onAdded(fn: (win: DriftWindow) => void): void {
    this.addedHooks.push(fn);
  }

  add(win: DriftWindow): void {
    this.windows.set(win.id, win);
    for (const hook of this.addedHooks) hook(win);
    win.base.on("closed", () => {
      this.windows.delete(win.id);
      for (const hook of this.closedHooks) {
        try {
          hook(win);
        } catch (e) {
          console.error("window close hook failed:", e);
        }
      }
    });
  }

  get(id: string): DriftWindow | undefined {
    return this.windows.get(id);
  }

  all(): DriftWindow[] {
    return [...this.windows.values()];
  }

  ofOverlay(wc: WebContents): DriftWindow | undefined {
    return this.all().find((w) => w.overlay?.webContents === wc);
  }

  ofChrome(wc: WebContents): DriftWindow | undefined {
    return this.all().find((w) => w.chrome.webContents === wc);
  }
}
