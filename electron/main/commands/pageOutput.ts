import { writeFileSync } from "node:fs";
import type { WebContents } from "electron";
import { safeFileName } from "../downloads/safety";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { noArgs, record, str } from "../ipc/validate";
import { pickSavePath } from "../lib/dialogs";

const MAX_TILES = 40;
const SCROLL_SETTLE_MS = 180;
const PAINTED = `new Promise(function (done) {
  var h = window.innerHeight, waits = [];
  for (var i = 0; i < document.images.length; i++) {
    var im = document.images[i], r = im.getBoundingClientRect();
    if (r.bottom < 0 || r.top > h || r.width === 0 || !im.decode) continue;
    waits.push(im.decode().catch(function () {}));
  }
  Promise.all(waits).then(function () {
    requestAnimationFrame(function () { requestAnimationFrame(function () { setTimeout(function () { done(true); }, 120); }); });
  });
  setTimeout(function () { done(false); }, 1500);
})`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface CaptureTile {
  dataUrl: string;
  y: number;
}
export interface FullPageCapture {
  tiles: CaptureTile[];
  pageWidth: number;
  pageHeight: number;
  viewportHeight: number;
  devicePixelRatio: number;
}

const pngDataUrl = (png: Buffer) => `data:image/png;base64,${png.toString("base64")}`;

export function decodeDataUrl(dataUrl: string): Buffer {
  const comma = dataUrl.indexOf(",");
  if (!dataUrl.startsWith("data:") || comma < 0) throw new Error("not a data URL");
  return Buffer.from(dataUrl.slice(comma + 1), "base64");
}

const HIDE_FIXED = `(function(){
  if (window.__driftFullPageHidden) return;
  var hidden = [];
  var all = document.querySelectorAll('*');
  for (var i = 0; i < all.length; i++) {
    var el = all[i];
    var cs = getComputedStyle(el);
    if (cs.position === 'fixed' || cs.position === 'sticky') { hidden.push([el, el.style.visibility]); el.style.visibility = 'hidden'; }
  }
  window.__driftFullPageHidden = hidden;
})();`;
const RESTORE_FIXED = `(function(){
  var hidden = window.__driftFullPageHidden;
  if (!hidden) return;
  hidden.forEach(function (pair) { pair[0].style.visibility = pair[1]; });
  window.__driftFullPageHidden = null;
})();`;
const METRICS = "({scrollWidth:document.documentElement.scrollWidth,scrollHeight:document.documentElement.scrollHeight,innerHeight:window.innerHeight,devicePixelRatio:window.devicePixelRatio,scrollY:window.scrollY})";
const POSITION = "({scrollHeight:document.documentElement.scrollHeight,scrollY:window.scrollY})";
const settleImages = (ms: number) => `new Promise(function (done) {
  var end = Date.now() + ${ms};
  (function check() {
    var h = window.innerHeight, pending = false;
    var imgs = document.images;
    for (var i = 0; i < imgs.length; i++) {
      var im = imgs[i], r = im.getBoundingClientRect();
      if (r.bottom < -h || r.top > h * 2 || r.width === 0) continue;
      if (!im.complete || (im.naturalWidth === 0 && (im.currentSrc || im.src))) { pending = true; break; }
    }
    if (!pending || Date.now() > end) done(true); else setTimeout(check, 80);
  })();
})`;

type Position = { scrollHeight: number; scrollY: number };

export async function captureFullPage(wc: WebContents): Promise<FullPageCapture> {
  const m = (await wc.executeJavaScript(METRICS)) as { scrollWidth: number; scrollHeight: number; innerHeight: number; devicePixelRatio: number; scrollY: number };
  await wc.executeJavaScript(HIDE_FIXED).catch(() => undefined);
  const viewportHeight = Math.max(1, m.innerHeight);
  const scrollTo = (top: number) => wc.executeJavaScript(`window.scrollTo({left:0,top:${top},behavior:"instant"});${POSITION}`) as Promise<Position>;
  let pageHeight = Math.max(viewportHeight, m.scrollHeight);
  const tiles: CaptureTile[] = [];
  try {
    for (let y = 0, steps = 0; steps < MAX_TILES; steps++) {
      const at = await scrollTo(y);
      pageHeight = Math.max(pageHeight, at.scrollHeight);
      await sleep(SCROLL_SETTLE_MS);
      if (y >= pageHeight - viewportHeight - 0.5) break;
      y += viewportHeight;
    }
    await wc.executeJavaScript(settleImages(3000)).catch(() => undefined);

    let y = 0;
    for (;;) {
      const at = await scrollTo(y);
      pageHeight = Math.max(viewportHeight, at.scrollHeight);
      const maxScroll = Math.max(0, pageHeight - viewportHeight);
      const actual = Math.min(at.scrollY, maxScroll);
      await sleep(SCROLL_SETTLE_MS);
      await wc.executeJavaScript(settleImages(1500)).catch(() => undefined);
      await wc.executeJavaScript(PAINTED).catch(() => undefined);
      const last = tiles[tiles.length - 1];
      if (last && Math.abs(last.y - actual) < 1) break;
      tiles.push({ dataUrl: pngDataUrl((await wc.capturePage()).toPNG()), y: actual });
      if (actual >= maxScroll - 0.5 || tiles.length >= MAX_TILES) break;
      y = actual + viewportHeight;
    }
  } finally {
    await wc.executeJavaScript(RESTORE_FIXED).catch(() => undefined);
    await wc.executeJavaScript(`window.scrollTo({left:0,top:${m.scrollY},behavior:"instant"})`).catch(() => undefined);
  }
  return { tiles, pageWidth: m.scrollWidth, pageHeight, viewportHeight, devicePixelRatio: m.devicePixelRatio };
}

export function registerPageOutputCommands(engine: BrowserEngine): void {
  const from = ["chrome", "overlay", "internal"] as const;
  const id64 = (raw: unknown) => ({ id: str(record(raw).id, 64) });
  const wcOf = (id: string): WebContents => {
    const wc = engine.tabs.webContentsOf(id);
    if (!wc || wc.isDestroyed()) throw new Error(`no webview for tab "${id}"`);
    return wc;
  };
  const pendingByWindow = new Map<string, string>();
  const slotOf = (sender: Electron.WebContents) => engine.windowOf(sender)?.id ?? "";

  engine.commands.register("show_print_ui", { allow: from, validate: id64, handler: (a) => void wcOf(a.id).print() });

  engine.commands.register("print_to_pdf", {
    allow: from,
    validate: id64,
    handler: async (a) => {
      const wc = wcOf(a.id);
      const file = await pickSavePath(`${safeFileName(engine.tabs.get(a.id)?.title || "page")}.pdf`, [{ name: "PDF", extensions: ["pdf"] }]);
      if (!file) return;
      writeFileSync(file, await wc.printToPDF({ printBackground: true }));
    },
  });

  engine.commands.register("save_page_as", {
    allow: from,
    validate: id64,
    handler: async (a) => {
      const wc = wcOf(a.id);
      const file = await pickSavePath(`${safeFileName(engine.tabs.get(a.id)?.title || "page")}.html`, [{ name: "Web page", extensions: ["html", "htm"] }]);
      if (file) await wc.savePage(file, "HTMLComplete");
    },
  });

  engine.commands.register("capture_screenshot", {
    allow: from,
    validate: id64,
    handler: async (a, ctx) => {
      const dataUrl = pngDataUrl((await wcOf(a.id).capturePage()).toPNG());
      pendingByWindow.set(slotOf(ctx.sender), dataUrl);
      return dataUrl;
    },
  });
  engine.commands.register("take_pending_screenshot", {
    allow: from,
    validate: noArgs,
    handler: (_a, ctx) => {
      const slot = slotOf(ctx.sender);
      const p = pendingByWindow.get(slot) ?? null;
      pendingByWindow.delete(slot);
      return p;
    },
  });
  engine.commands.register("start_area_screenshot", {
    allow: ["chrome", "overlay"],
    validate: noArgs,
    handler: (_a, ctx) => {
      const win = engine.windowOf(ctx.sender);
      const id = win && engine.tabs.activeOf(win.id);
      if (!win || !id) throw new Error("no page to photograph");
      wcOf(id);
      const { width, height } = win.base.getContentBounds();
      engine.overlays.show(win, "screenshot-area", { left: 0, top: 0, width, height }, { tabId: id });
      win.overlay?.webContents.focus();
    },
  });
  engine.commands.register("capture_area_screenshot", {
    allow: ["overlay"],
    validate: (raw) => {
      const r = record(raw);
      const n = (v: unknown) => {
        if (typeof v !== "number" || !Number.isFinite(v)) throw new Error("expected a number");
        return v;
      };
      return { id: str(r.id, 64), x: n(r.x), y: n(r.y), width: n(r.width), height: n(r.height) };
    },
    handler: async (a, ctx) => {
      const wc = wcOf(a.id);
      const win = engine.windowOf(ctx.sender);
      const layer = win?.overlay?.getBounds();
      if (!win || !layer) throw new Error("no layer to read the area from");
      const page = win.visibleViews().find((v) => v.webContents === wc)?.getBounds() ?? win.pageBounds();
      const left = Math.max(0, Math.round(layer.x + a.x - page.x));
      const top = Math.max(0, Math.round(layer.y + a.y - page.y));
      const width = Math.min(Math.round(a.width), page.width - left);
      const height = Math.min(Math.round(a.height), page.height - top);
      if (width < 1 || height < 1) throw new Error("the area is outside the page");
      pendingByWindow.set(win.id, pngDataUrl((await wc.capturePage({ x: left, y: top, width, height })).toPNG()));
    },
  });
  engine.commands.register("capture_window_layers", {
    allow: ["overlay"],
    validate: noArgs,
    handler: async (_a, ctx) => {
      const win = engine.windowOf(ctx.sender);
      if (!win) throw new Error("no window to photograph");
      const { width, height } = win.base.getContentBounds();
      const shoot = async (wc: WebContents, x: number, y: number, w: number, h: number) => ({ dataUrl: pngDataUrl((await wc.capturePage()).toPNG()), x, y, width: w, height: h });
      const layers = [await shoot(win.chrome.webContents, 0, 0, width, height)];
      for (const view of win.visibleViews()) {
        const b = view.getBounds();
        layers.push(await shoot(view.webContents, b.x, b.y, b.width, b.height));
      }
      return { width, height, layers };
    },
  });
  engine.commands.register("capture_full_page_screenshot", { allow: from, validate: id64, handler: (a) => captureFullPage(wcOf(a.id)) });
  engine.commands.register("stash_screenshot", {
    allow: from,
    validate: (raw) => ({ dataUrl: str(record(raw).dataUrl, 200_000_000) }),
    handler: (a, ctx) => void pendingByWindow.set(slotOf(ctx.sender), a.dataUrl),
  });
  engine.commands.register("save_screenshot", {
    allow: from,
    validate: (raw) => ({ dataUrl: str(record(raw).dataUrl, 200_000_000) }),
    handler: async (a) => {
      const bytes = decodeDataUrl(a.dataUrl);
      const file = await pickSavePath("screenshot.png", [{ name: "PNG", extensions: ["png"] }]);
      if (!file) return false;
      writeFileSync(file, bytes);
      return true;
    },
  });
}
