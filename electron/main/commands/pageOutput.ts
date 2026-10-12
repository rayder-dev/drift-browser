import { writeFileSync } from "node:fs";
import type { WebContents } from "electron";
import { safeFileName } from "../downloads/safety";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { noArgs, record, str } from "../ipc/validate";
import { pickSavePath } from "../lib/dialogs";

// Print, save-as and screenshots. Port of commands/print.rs, commands/screenshot.rs, screenshot.rs
// and save_page_as in commands/navigation.rs.

const MAX_TILES = 40;
const SCROLL_SETTLE_MS = 180;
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

/** The bytes of a `data:` URL, or an error for anything else. */
export function decodeDataUrl(dataUrl: string): Buffer {
  const comma = dataUrl.indexOf(",");
  if (!dataUrl.startsWith("data:") || comma < 0) throw new Error("not a data URL");
  return Buffer.from(dataUrl.slice(comma + 1), "base64");
}

// Fixed and sticky elements would repeat in every tile of a full-page capture; they are hidden meanwhile.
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

/** The whole page as screen-high tiles taken while scrolling; the page's editor stitches them. */
export async function captureFullPage(wc: WebContents): Promise<FullPageCapture> {
  const m = (await wc.executeJavaScript(METRICS)) as { scrollWidth: number; scrollHeight: number; innerHeight: number; devicePixelRatio: number; scrollY: number };
  await wc.executeJavaScript(HIDE_FIXED).catch(() => undefined);
  const viewportHeight = Math.max(1, m.innerHeight);
  const pageHeight = Math.max(viewportHeight, m.scrollHeight);
  const maxScroll = Math.max(0, pageHeight - viewportHeight);
  const tiles: CaptureTile[] = [];
  try {
    let y = 0;
    for (;;) {
      const target = Math.min(y, maxScroll);
      await wc.executeJavaScript(`window.scrollTo(0,${target})`);
      await sleep(SCROLL_SETTLE_MS);
      tiles.push({ dataUrl: pngDataUrl((await wc.capturePage()).toPNG()), y: target });
      if (target >= maxScroll - 0.5 || tiles.length >= MAX_TILES) break;
      y = target + viewportHeight;
    }
  } finally {
    await wc.executeJavaScript(RESTORE_FIXED).catch(() => undefined);
    await wc.executeJavaScript(`window.scrollTo(0,${m.scrollY})`).catch(() => undefined);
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
  /** The last screenshot, handed to the screenshot editor page when it opens. */
  let pending: string | null = null;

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
    handler: async (a) => {
      const dataUrl = pngDataUrl((await wcOf(a.id).capturePage()).toPNG());
      pending = dataUrl;
      return dataUrl;
    },
  });
  engine.commands.register("take_pending_screenshot", {
    allow: from,
    validate: noArgs,
    handler: () => {
      const p = pending;
      pending = null;
      return p;
    },
  });
  engine.commands.register("capture_full_page_screenshot", { allow: from, validate: id64, handler: (a) => captureFullPage(wcOf(a.id)) });
  engine.commands.register("stash_screenshot", {
    allow: from,
    validate: (raw) => ({ dataUrl: str(record(raw).dataUrl, 200_000_000) }),
    handler: (a) => void (pending = a.dataUrl),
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
