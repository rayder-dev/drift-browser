import { readFileSync, statSync } from "node:fs";
import { writeAtomic } from "../storage/atomicFile";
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

const MAX_IMPORT_BYTES = 64 * 1024 * 1024;

function readImportFile(file: string): string {
  if (statSync(file).size > MAX_IMPORT_BYTES) throw new Error("That file is too large to import.");
  return readFileSync(file, "utf8");
}

function saveExport(file: string, text: string): void {
  try {
    writeAtomic(file, text);
  } catch (e) {
    throw new Error(`Couldn’t save the file: ${(e as Error).message}`);
  }
}

export function registerImportExportCommands(engine: BrowserEngine, bookmarks: BookmarksStore, lock: HiddenLock, history: HistoryStore): void {
  const from = ["chrome", "overlay", "internal"] as const;
  const visibleBookmarks = () => (lock.isOpen() ? bookmarks.list() : bookmarks.list().filter((b) => !b.hidden));
  const bookmarksChanged = () => engine.broadcast("bookmarks-changed", visibleBookmarks());
  const historyChanged = () => engine.broadcast("history-changed", null);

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
      saveExport(file, exportNetscape("Bookmarks", visibleBookmarks().map((b) => [b.url, b.title, b.createdAt] as const)));
    },
  });

  engine.commands.register("import_bookmarks", {
    allow: from,
    validate: noArgs,
    handler: async () => {
      const file = await pickFile(HTML);
      if (!file) return 0;
      const entries = navigable(parseNetscape(readImportFile(file)), "bookmark");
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
      saveExport(file, exportNetscape("History", history.recent(undefined, Number.MAX_SAFE_INTEGER).map((e) => [e.url, e.title, e.visitedAt] as const)));
    },
  });

  engine.commands.register("import_history", {
    allow: from,
    validate: noArgs,
    handler: async () => {
      const file = await pickFile(HTML);
      if (!file) return 0;
      const now = Date.now();
      const entries = navigable(parseNetscape(readImportFile(file)), "history").map((e) => ({
        url: e.url,
        title: e.title,
        visitedAt: e.addDate !== null ? Math.min(e.addDate * 1000, now) : now,
      }));
      const added = history.import(entries);
      if (added > 0) historyChanged();
      return added;
    },
  });

  engine.commands.register("list_import_sources", { allow: from, validate: noArgs, handler: () => availableSources() });

  engine.commands.register("import_from_browser", {
    allow: from,
    validate: (raw) => ({ source: str(record(raw).source, 32) }),
    handler: (a) => {
      const marks = bookmarks.addMany(readBookmarks(a.source).map((b) => [b.url, b.title] as [string, string]));
      if (marks > 0) bookmarksChanged();
      const visits = readHistory(a.source).map((v) => ({ url: v.url, title: v.title.slice(0, 300), visitedAt: v.visitedAt }));
      const added = history.import(visits);
      if (added > 0) historyChanged();
      return { bookmarks: marks, history: added };
    },
  });
}
