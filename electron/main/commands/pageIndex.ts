import type { BrowserEngine } from "../engine/BrowserEngine";
import { INJECTED } from "../injected";
import { noArgs, record, str } from "../ipc/validate";
import { isWebContent } from "../lib/urlPolicy";
import type { PageIndexStore } from "../pageIndex/storage";
import type { Settings } from "../settings/settings";

const UI = ["chrome", "overlay", "internal"] as const;
const MAX_SEARCH_HITS = 200;

/**
 * Finding a page again by something it said. Port of commands/page_index.rs: the page hands over its
 * visible text once it has settled, and the History page searches what was kept. Off by default; a
 * private tab is never indexed.
 */
export function registerPageIndexCommands(engine: BrowserEngine, index: PageIndexStore, settings: () => Settings): void {
  // The script runs after the page has rendered: at the start there is no text to read yet.
  engine.tabs.on("loading", (id, _w, loading) => {
    if (loading || !settings().indexPageText) return;
    const info = engine.tabs.get(id);
    const wc = engine.tabs.webContentsOf(id);
    if (!info || info.incognito || !wc || wc.isDestroyed() || !isWebContent(wc.getURL())) return;
    void wc.executeJavaScript(INJECTED.pageIndexExtract).catch(() => undefined);
  });

  // Reached from page context, so nothing the page says about who it is can be trusted: the address
  // the text is filed under is the tab's own, never the one in the call.
  engine.scripts.handle("index_page_text", (ctx, args, from) => {
    if (!settings().indexPageText || ctx.incognito || !from.isTop) return;
    const url = engine.tabs.get(ctx.tabId)?.url;
    if (!url || !isWebContent(url)) return;
    index.record(url, typeof args.title === "string" ? args.title : "", typeof args.text === "string" ? args.text : "");
  });

  engine.commands.register("search_page_text", {
    allow: UI,
    validate: (raw) => {
      const limit = record(raw).limit;
      if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 0) throw new Error("expected a count");
      return { query: str(record(raw).query, 500), limit: Math.min(limit, MAX_SEARCH_HITS) };
    },
    handler: (a) => index.search(a.query, a.limit),
  });
  engine.commands.register("clear_page_text_index", { allow: UI, validate: noArgs, handler: () => index.clear() });
}
