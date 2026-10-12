import type { BrowserEngine } from "../engine/BrowserEngine";
import type { HistoryStore } from "../history/storage";
import { isWebContent } from "../lib/urlPolicy";
import type { PageIndexStore } from "../pageIndex/storage";
import { noArgs, optStr, record, str } from "../ipc/validate";

const DAY_MS = 24 * 60 * 60 * 1000;
const PRUNE_EVERY_MS = 6 * 60 * 60 * 1000;

/** Optional whole number in a range, as the old u32 arguments were. */
function optCount(v: unknown, max: number): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > max) throw new Error("expected a small whole number");
  return v;
}

/** Port of src-tauri/src/commands/history.rs (export and import follow with the file dialogs). */
export function registerHistoryCommands(engine: BrowserEngine, history: HistoryStore, index?: Pick<PageIndexStore, "clear" | "removeUrl">): void {
  const everywhere = ["chrome", "overlay", "internal"] as const;

  engine.commands.register("get_history", {
    allow: everywhere,
    validate: (raw) => {
      const r = raw === undefined || raw === null ? {} : record(raw);
      return { query: optStr(r.query, 500), limit: optCount(r.limit, 1_000_000), offset: optCount(r.offset, 100_000_000) };
    },
    handler: (a) => history.recentPage(a.query, a.offset ?? 0, a.limit ?? 500),
  });

  engine.commands.register("clear_history", {
    allow: everywhere,
    validate: noArgs,
    handler: () => {
      history.clear();
      index?.clear();
    },
  });

  engine.commands.register("remove_history_entry", {
    allow: everywhere,
    validate: (raw) => ({ url: str(record(raw).url) }),
    handler: (a) => {
      const removed = history.removeUrl(a.url) > 0;
      if (removed) index?.removeUrl(a.url);
      if (removed) engine.broadcast("history-changed", null);
      return removed;
    },
  });

  engine.commands.register("remove_history_visit", {
    allow: everywhere,
    validate: (raw) => {
      const r = record(raw);
      if (typeof r.visitedAt !== "number" || !Number.isFinite(r.visitedAt)) throw new Error("expected a time");
      return { url: str(r.url), visitedAt: r.visitedAt };
    },
    handler: (a) => {
      const removed = history.removeVisit(a.url, a.visitedAt);
      if (removed) engine.broadcast("history-changed", null);
      return removed;
    },
  });
}

/**
 * Puts the pages tabs go to into history. Private tabs and the browser's own pages are left out,
 * and the real title replaces the stand-in host name once the page has one.
 */
export function recordVisits(engine: BrowserEngine, history: HistoryStore): void {
  engine.tabs.on("navigated", (tab) => {
    if (!tab.incognito && isWebContent(tab.url)) history.record(tab.url, tab.title);
  });
  engine.tabs.on("titled", (tab) => {
    if (!tab.incognito && isWebContent(tab.url)) history.updateLastTitle(tab.url, tab.title);
  });
}

/**
 * Deletes visits older than the retention the person chose (0 means keep everything), shortly
 * after start and then every six hours. `onPruned` gets the addresses that remain, so other
 * stores built on history (the page-text index) can drop what is gone.
 */
export function startHistoryRetention(
  engine: BrowserEngine,
  history: HistoryStore,
  retentionDays: () => number,
  onPruned: (remaining: Set<string>) => void = () => undefined,
): () => void {
  const prune = () => {
    const days = retentionDays();
    if (days === 0) return;
    const removed = history.removeOlderThan(Date.now() - days * DAY_MS);
    if (removed === 0) return;
    onPruned(new Set(history.recent(undefined, Number.MAX_SAFE_INTEGER).map((e) => e.url)));
    engine.broadcast("history-changed", null);
  };
  let interval: NodeJS.Timeout | undefined;
  const first = setTimeout(() => {
    prune();
    interval = setInterval(prune, PRUNE_EVERY_MS);
    interval.unref();
  }, 20_000);
  first.unref();
  return () => {
    clearTimeout(first);
    if (interval) clearInterval(interval);
  };
}
