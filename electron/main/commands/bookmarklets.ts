import { checkAll } from "../bookmarks/linkCheck";
import type { HiddenLock } from "../bookmarks/lock";
import type { BookmarksStore } from "../bookmarks/storage";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { noArgs, record, str } from "../ipc/validate";
import { isWebContent } from "../lib/urlPolicy";

/** The text of a `javascript:` bookmark, as the engine would run it (percent-decoded). */
export function bookmarkletSource(url: string): string | null {
  if (!url.toLowerCase().startsWith("javascript:")) return null;
  const body = url.slice("javascript:".length);
  try {
    return decodeURIComponent(body);
  } catch {
    return body;
  }
}

/** check_bookmark_links and run_bookmarklet. */
export function registerBookmarkletCommands(engine: BrowserEngine, bookmarks: BookmarksStore, lock: HiddenLock): void {
  const from = ["chrome", "overlay", "internal"] as const;
  const visible = () => (lock.isOpen() ? bookmarks.list() : bookmarks.list().filter((b) => !b.hidden));

  engine.commands.register("check_bookmark_links", {
    allow: from,
    validate: noArgs,
    handler: () => checkAll(visible().map((b) => [b.id, b.url, b.title] as const)),
  });

  // A bookmark that is a script runs in the page the person is on, never on a browser page.
  engine.commands.register("run_bookmarklet", {
    allow: from,
    validate: (raw) => ({ tabId: str(record(raw).tabId, 64), bookmarkId: str(record(raw).bookmarkId, 64) }),
    handler: async (a) => {
      const tab = engine.tabs.get(a.tabId);
      if (!tab) throw new Error("tab not found");
      if (!isWebContent(tab.url)) throw new Error("Bookmarklets only run on web pages.");
      const bookmark = visible().find((b) => b.id === a.bookmarkId);
      if (!bookmark) throw new Error("That bookmark no longer exists.");
      const source = bookmarkletSource(bookmark.url);
      if (source === null) throw new Error("That bookmark is not a bookmarklet.");
      const wc = engine.tabs.webContentsOf(a.tabId);
      if (!wc || wc.isDestroyed()) throw new Error("tab webview not found");
      await wc.executeJavaScript(`(function(){${source}\n})();`).catch(() => undefined);
    },
  });
}
