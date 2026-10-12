import type { BrowserEngine } from "../engine/BrowserEngine";
import { INJECTED } from "../injected";
import { noArgs, record, str } from "../ipc/validate";
import { clampBlocks, clampHeading, type SavedArticlesStore } from "../reading/articles";

const UI = ["chrome", "overlay", "internal"] as const;
/** Width the reading panel takes on the right of the page; the same as the panel's own CSS width. */
export const READING_PANEL_WIDTH = 400;
const MAX_FEEDS_PER_PAGE = 10;
const MAX_FEED_TITLE_CHARS = 200;

export interface Feed {
  url: string;
  title: string;
}

/** What is worth keeping out of what a page reported: web addresses only, no repeats, at most ten, short titles. */
export function sanitizeFeeds(raw: unknown): Feed[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Feed[] = [];
  for (const f of raw) {
    const o = f as Partial<Feed> | null;
    if (!o || typeof o.url !== "string" || !/^https?:\/\//i.test(o.url) || seen.has(o.url)) continue;
    seen.add(o.url);
    out.push({ url: o.url, title: Array.from(typeof o.title === "string" ? o.title : "").slice(0, MAX_FEED_TITLE_CHARS).join("") });
    if (out.length >= MAX_FEEDS_PER_PAGE) break;
  }
  return out;
}

/**
 * Reading mode, saved articles and feed discovery. Port of reader_mode.rs, commands/saved_articles.rs
 * and the feeds half of commands/navigation.rs. `panelOpen` holds the windows whose reading panel is
 * showing: the page makes room for it on the right.
 */
export function registerReadingCommands(engine: BrowserEngine, articles: SavedArticlesStore, panelOpen: Set<string>): void {
  // ---- reading mode -----------------------------------------------------------------------------

  // Tabs asked for their article and not yet answered. The extraction call is open to every page, so a
  // page in another tab must not be able to put its own "article" into the panel unprompted.
  const awaiting = new Set<string>();

  engine.commands.register("open_reading_mode", {
    allow: UI,
    validate: (raw) => ({ id: str(record(raw).id, 64) }),
    handler: async (a) => {
      const wc = engine.tabs.webContentsOf(a.id);
      const windowId = engine.tabs.windowIdOf(a.id);
      if (!wc || wc.isDestroyed() || !windowId) throw new Error(`no webview for tab "${a.id}"`);
      awaiting.add(a.id);
      panelOpen.add(windowId);
      engine.relayout();
      await wc.executeJavaScript(INJECTED.readingExtract);
    },
  });

  engine.commands.register("close_reading_mode", {
    allow: UI,
    validate: noArgs,
    handler: (_a, ctx) => {
      const win = engine.windowOf(ctx.sender);
      awaiting.clear();
      if (win) panelOpen.delete(win.id);
      engine.relayout();
    },
  });

  engine.scripts.handle("reading_mode_extract", (ctx, args, from) => {
    if (!from.isTop || !awaiting.delete(ctx.tabId)) throw new Error("no reading-mode extraction was requested for this tab");
    engine.windows.get(ctx.windowId)?.send("reading-mode-content", {
      tabId: ctx.tabId,
      title: clampHeading(args.title),
      siteName: clampHeading(args.siteName),
      blocks: clampBlocks(args.blocks),
    });
  });
  engine.tabs.on("closed", (id) => awaiting.delete(id));

  // ---- saved articles ---------------------------------------------------------------------------

  const changed = () => engine.broadcast("saved-articles-changed", null);
  engine.commands.register("save_article", {
    allow: UI,
    validate: (raw) => {
      const r = record(raw);
      return { url: str(r.url, 8192), title: clampHeading(str(r.title, 100_000)), siteName: clampHeading(str(r.siteName, 100_000)), blocks: clampBlocks(r.blocks) };
    },
    handler: (a) => {
      const saved = articles.add(a.url, a.title, a.siteName, a.blocks);
      changed();
      return saved;
    },
  });
  engine.commands.register("list_saved_articles", { allow: UI, validate: noArgs, handler: () => articles.list() });
  engine.commands.register("is_article_saved", { allow: UI, validate: (raw) => ({ url: str(record(raw).url, 8192) }), handler: (a) => articles.isSaved(a.url) });
  engine.commands.register("remove_saved_article", {
    allow: UI,
    validate: (raw) => ({ id: str(record(raw).id, 128) }),
    handler: (a) => {
      articles.remove(a.id);
      changed();
    },
  });
  engine.commands.register("update_saved_article_note", {
    allow: UI,
    validate: (raw) => ({ id: str(record(raw).id, 128), note: str(record(raw).note, 1_000_000) }),
    handler: (a) => {
      const updated = articles.updateNote(a.id, a.note);
      changed();
      return updated;
    },
  });

  // ---- feeds ------------------------------------------------------------------------------------

  const feeds = new Map<string, Feed[]>();
  // A new page starts with no feeds; the detection script runs once it has settled.
  engine.tabs.on("loading", (id, windowId, loading) => {
    if (loading) {
      if (feeds.delete(id)) engine.windows.get(windowId)?.send("tab-feeds-changed", { id, feeds: [] });
      return;
    }
    const wc = engine.tabs.webContentsOf(id);
    if (wc && !wc.isDestroyed() && /^https?:/i.test(wc.getURL())) void wc.executeJavaScript(INJECTED.feedsDetect).catch(() => undefined);
  });
  engine.tabs.on("closed", (id) => feeds.delete(id));

  engine.scripts.handle("report_page_feeds", (ctx, args, from) => {
    if (!from.isTop) return;
    const clean = sanitizeFeeds(args.feeds);
    if (clean.length === 0) feeds.delete(ctx.tabId);
    else feeds.set(ctx.tabId, clean);
    engine.windows.get(ctx.windowId)?.send("tab-feeds-changed", { id: ctx.tabId, feeds: clean });
  });
  engine.commands.register("get_page_feeds", { allow: UI, validate: (raw) => ({ id: str(record(raw).id, 64) }), handler: (a) => feeds.get(a.id) ?? [] });
}
