import { readFileSync, writeFileSync } from "node:fs";
import type { BookmarksStore } from "../bookmarks/storage";
import type { HiddenLock } from "../bookmarks/lock";
import { availableSources, readBookmarks, readHistory } from "../bookmarks/chromiumImport";
import type { BrowserEngine } from "../engine/BrowserEngine";
import type { HistoryStore } from "../history/storage";
import { noArgs, record, str } from "../ipc/validate";
import { pickFile, pickSavePath } from "../lib/dialogs";
import { exportNetscape, parseNetscape } from "../lib/netscape";
import { isNavigable } from "../lib/urlPolicy";

const HTML = [{ name: "HTML", extensions: ["html", "htm"] }];

/** Export and import of bookmarks and history as HTML files, and import from other browsers. */
export function registerImportExportCommands(engine: BrowserEngine, bookmarks: BookmarksStore, lock: HiddenLock, history: HistoryStore): void {
  const from = ["chrome", "overlay", "internal"] as const;
  const visibleBookmarks = () => (lock.isOpen() ? bookmarks.list() : bookmarks.list().filter((b) => !b.hidden));
  const bookmarksChanged = () => engine.broadcast("bookmarks-changed", visibleBookmarks());

  /** Addresses a browser may open; the rest of an imported file is dropped with a note in the log. */
  const navigable = <T extends { url: string }>(items: T[], what: string): T[] => {
    const ok = items.filter((i) => isNavigable(i.url));
    if (ok.length !== items.length) console.warn(`${what} import skipped ${items.length - ok.length} entries with unsupported addresses`);
    return ok;
  };

  engine.commands.register("export_bookmarks", {
    allow: from,
    validate: noArgs,
    handler: async () => {
      const file = await pickSavePath("bookmarks.html", HTML);
      if (!file) return;
      writeFileSync(file, exportNetscape("Bookmarks", visibleBookmarks().map((b) => [b.url, b.title, b.createdAt] as const)));
    },
  });

  engine.commands.register("import_bookmarks", {
    allow: from,
    validate: noArgs,
    handler: async () => {
      const file = await pickFile(HTML);
      if (!file) return 0;
      const entries = navigable(parseNetscape(readFileSync(file, "utf8")), "bookmark");
      const added = bookmarks.addMany(entries.map((e) => [e.url, e.title] as [string, string]));
      bookmarksChanged();
      return added;
    },
  });

  engine.commands.register("export_history", {
    allow: from,
    validate: noArgs,
    handler: async () => {
      const file = await pickSavePath("history.html", HTML);
      if (!file) return;
      writeFileSync(file, exportNetscape("History", history.recent(undefined, Number.MAX_SAFE_INTEGER).map((e) => [e.url, e.title, e.visitedAt] as const)));
    },
  });

  engine.commands.register("import_history", {
    allow: from,
    validate: noArgs,
    handler: async () => {
      const file = await pickFile(HTML);
      if (!file) return 0;
      const now = Date.now();
      const entries = navigable(parseNetscape(readFileSync(file, "utf8")), "history").map((e) => ({
        url: e.url,
        title: e.title,
        visitedAt: e.addDate !== null ? e.addDate * 1000 : now,
      }));
      return history.import(entries);
    },
  });

  engine.commands.register("list_import_sources", { allow: from, validate: noArgs, handler: () => availableSources() });

  // Brings bookmarks and the most recent history of another browser over.
  engine.commands.register("import_from_browser", {
    allow: from,
    validate: (raw) => ({ source: str(record(raw).source, 32) }),
    handler: (a) => {
      const marks = bookmarks.addMany(readBookmarks(a.source).map((b) => [b.url, b.title] as [string, string]));
      if (marks > 0) bookmarksChanged();
      const visits = readHistory(a.source).map((v) => ({ url: v.url, title: v.title.slice(0, 300), visitedAt: v.visitedAt }));
      return { bookmarks: marks, history: history.import(visits) };
    },
  });
}
