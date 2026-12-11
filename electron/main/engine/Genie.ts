import { BaseWindow, BrowserWindow, screen, type Display, type Point, type Rectangle } from "electron";
import path from "node:path";
import { buttonPoint } from "./taskbarPoint";
import { TaskbarProbe } from "./taskbarProbe";
import type { DriftWindow } from "./WindowManager";

const WM_SYSCOMMAND = 0x0112;
const SC_MINIMIZE = 0xf020;
const DURATION_MS = 420;
const BUTTON_WIDTH = 24;
const GIVE_UP_MS = 2500;
const NEVER_MINIMIZED_MS = 1500;

interface Part {
  url: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Snapshot {
  rect: Rectangle;
  parts: Part[];
}

let wanted: () => boolean = () => true;
export function setGenieWanted(fn: () => boolean): void {
  wanted = fn;
}

const disabled = (): boolean =>
  process.platform !== "win32" ||
  !wanted() ||
  process.env.DRIFT_NO_GENIE === "1" ||
  process.env.DRIFT_SMOKE === "1" ||
  !!process.env.DRIFT_SHOT ||
  !!process.env.DRIFT_CLICKS ||
  !!process.env.DRIFT_TOUR;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

let sharedChain: Promise<void> = Promise.resolve();

let overlay: BrowserWindow | null = null;
let overlayLoaded: Promise<void> | null = null;

const OVERLAY_IDLE_MS = 30_000;
let overlayIdle: NodeJS.Timeout | null = null;

function dropOverlay(): void {
  if (overlayIdle) clearTimeout(overlayIdle);
  overlayIdle = null;
  const old = overlay;
  overlay = null;
  overlayLoaded = null;
  if (old && !old.isDestroyed()) old.destroy();
}

function scheduleOverlayDrop(): void {
  if (overlayIdle) clearTimeout(overlayIdle);
  overlayIdle = setTimeout(dropOverlay, OVERLAY_IDLE_MS);
  overlayIdle.unref();
}

function ensureOverlay(): Promise<BrowserWindow> {
  if (overlayIdle) clearTimeout(overlayIdle);
  overlayIdle = null;
  if (!overlay || overlay.isDestroyed()) {
    overlay = new BrowserWindow({
      show: false,
      frame: false,
      transparent: true,
      focusable: false,
      skipTaskbar: true,
      type: "toolbar",
      resizable: false,
      movable: false,
      hasShadow: false,
      thickFrame: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    overlay.setIgnoreMouseEvents(true);
    overlay.setAlwaysOnTop(true, "screen-saver");
    overlay.webContents.on("will-navigate", (e) => e.preventDefault());
    overlay.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    overlayLoaded = overlay.loadFile(path.join(__dirname, "assets", "genie", "genie.html"));
  }
  const win = overlay;
  return (overlayLoaded ?? Promise.resolve()).then(() => win);
}

function dropOverlayIfAlone(): void {
  setImmediate(() => {
    if (!BaseWindow.getAllWindows().every((w) => w === overlay)) return;
    dropOverlay();
    probe.stop();
  });
}

const probe = new TaskbarProbe();
const BUTTON_WAIT_MS = 350;

export class GenieEffect {
  private rect: Rectangle | null = null;
  private minimized = false;
  private gone = false;
  private snapshot: Snapshot | null = null;
  private downJobs = 0;
  private downToken = 0;
  private abortPlay: (() => void) | null = null;

  constructor(private readonly win: DriftWindow) {
    if (disabled()) return;
    const base = win.base;
    const remember = (): void => {
      if (base.isDestroyed() || base.isMinimized()) return;
      const c = base.getContentBounds();
      if (c.width > 0 && c.height > 0 && c.x > -10000) this.rect = c;
    };
    base.on("resize", remember);
    base.on("move", remember);
    base.on("maximize", remember);
    base.on("unmaximize", remember);
    base.on("show", remember);
    base.hookWindowMessage(WM_SYSCOMMAND, (wParam) => {
      if ((wParam.readUInt32LE(0) & 0xfff0) === SC_MINIMIZE) this.down();
    });
    base.on("minimize", () => {
      if (!base.isMinimized()) return;
      this.down();
      this.gone = true;
    });
    const back = (): void => this.up();
    base.on("restore", back);
    base.on("maximize", back);
    base.on("show", back);
    base.on("focus", back);
    base.once("closed", () => {
      this.snapshot = null;
      dropOverlayIfAlone();
    });
    base.on("focus", () => probe.warm());
    base.on("blur", () => probe.warm());
    setTimeout(() => {
      if (!base.isDestroyed()) probe.warm();
    }, 1500).unref();
  }

  minimize(): void {
    this.down();
    this.win.base.minimize();
  }

  private remembered(): Rectangle | null {
    const base = this.win.base;
    if (!base.isMinimized() && !base.isDestroyed()) {
      const c = base.getContentBounds();
      if (c.width > 0 && c.height > 0 && c.x > -10000) this.rect = c;
    }
    return this.rect;
  }

  private down(): void {
    const base = this.win.base;
    if (disabled() || this.minimized || base.isDestroyed()) return;
    const rect = this.remembered();
    if (!rect) return;
    this.minimized = true;
    void ensureOverlay().catch(() => undefined);
    base.setOpacity(0);
    base.setIgnoreMouseEvents(true);
    const display = screen.getDisplayMatching(rect);
    const cursor = screen.getCursorScreenPoint();
    const taken = this.capture(rect);
    const token = ++this.downToken;
    this.downJobs++;
    this.queue(async () => {
      try {
        const [snapshot, buttons] = await Promise.all([taken, probe.buttons(BUTTON_WAIT_MS)]);
        if (token !== this.downToken) return;
        this.snapshot = snapshot;
        if (snapshot) await this.play(snapshot, display, buttonPoint(display, cursor, buttons), false, token);
      } finally {
        this.downJobs--;
      }
    });
    setTimeout(() => {
      if (token === this.downToken && this.minimized && !this.gone && !base.isDestroyed()) {
        this.minimized = false;
        this.snapshot = null;
        this.reveal();
      }
    }, NEVER_MINIMIZED_MS).unref();
  }

  private up(): void {
    const base = this.win.base;
    if (!this.minimized || !this.gone || base.isDestroyed() || base.isMinimized()) return;
    this.minimized = false;
    this.gone = false;
    if (this.downJobs > 0) {
      this.downToken++;
      this.snapshot = null;
      this.abortPlay?.();
      this.reveal();
      return;
    }
    void ensureOverlay().catch(() => undefined);
    const cursor = screen.getCursorScreenPoint();
    this.queue(async () => {
      try {
        const snapshot = this.snapshot;
        this.snapshot = null;
        const now = this.remembered();
        if (snapshot && now && now.width === snapshot.rect.width && now.height === snapshot.rect.height) {
          const display = screen.getDisplayMatching(now);
          await this.play({ ...snapshot, rect: now }, display, buttonPoint(display, cursor, await probe.buttons(BUTTON_WAIT_MS)), true);
        }
      } finally {
        this.reveal();
      }
    });
  }

  private reveal(): void {
    const base = this.win.base;
    if (base.isDestroyed()) return;
    base.setOpacity(1);
    base.setIgnoreMouseEvents(false);
  }

  private queue(job: () => Promise<void>): void {
    sharedChain = sharedChain.then(job).catch(() => undefined);
  }

  private async capture(rect: Rectangle): Promise<Snapshot | null> {
    try {
      const views = [this.win.chrome, ...this.win.visibleViews()];
      const shots = views.map((view) => {
        const wc = view.webContents;
        const b = view === this.win.chrome ? { x: 0, y: 0, width: rect.width, height: rect.height } : view.getBounds();
        return wc.isDestroyed() ? Promise.resolve(null) : wc.capturePage().then((image) => ({ image, b }), () => null);
      });
      const parts: Part[] = [];
      for (const shot of await Promise.all(shots)) {
        if (!shot || shot.image.isEmpty()) continue;
        const { image, b } = shot;
        parts.push({ url: `data:image/jpeg;base64,${image.toJPEG(88).toString("base64")}`, x: b.x, y: b.y, w: b.width, h: b.height });
      }
      return parts.length > 0 ? { rect, parts } : null;
    } catch {
      return null;
    }
  }

  private async play(snapshot: Snapshot, display: Display, target: Point, restore: boolean, token?: number): Promise<void> {
    let o: BrowserWindow | null = null;
    try {
      o = await Promise.race([ensureOverlay(), sleep(GIVE_UP_MS).then(() => null)]);
      if (!o || o.isDestroyed()) return;
      o.setBounds(display.bounds);
      o.setBounds(display.bounds);
      const d = o.getBounds();
      const config = {
        display: { w: d.width, h: d.height },
        rect: { x: snapshot.rect.x - d.x, y: snapshot.rect.y - d.y, w: snapshot.rect.width, h: snapshot.rect.height },
        target: { x: target.x - d.x, y: target.y - d.y },
        targetWidth: BUTTON_WIDTH,
        parts: snapshot.parts,
        restore,
        duration: DURATION_MS,
      };
      await o.webContents.executeJavaScript(`genie.prepare(${JSON.stringify(config)})`);
      o.showInactive();
      const cut = new Promise<void>((resolve) => {
        this.abortPlay = resolve;
      });
      if (token !== undefined && token !== this.downToken) return;
      await Promise.race([o.webContents.executeJavaScript("genie.run()"), sleep(GIVE_UP_MS), cut]);
      if (restore) {
        this.reveal();
        await sleep(60);
      }
    } catch {
      void 0;
    } finally {
      this.abortPlay = null;
      if (o && !o.isDestroyed()) {
        o.hide();
        void o.webContents.executeJavaScript("genie.clear()").catch(() => undefined);
      }
      scheduleOverlayDrop();
    }
  }
}
