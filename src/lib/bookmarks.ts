import { useEffect, useState } from "react";
import { listen } from "./events";
import { Bookmark, getBookmarks } from "./tauriApi";

/**
 * Live bookmarks list, kept in sync across every consumer (BookmarksBar, the
 * address bar's star button, the tab context menu) via the "bookmarks-changed"
 * event the backend broadcasts whenever add_bookmark/remove_bookmark runs —
 * same pattern as useSettings.ts.
 */
export function useBookmarks() {
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);

  useEffect(() => {
    getBookmarks()
      .then(setBookmarks)
      .catch(() => {});

    const unlisten = listen<Bookmark[]>("bookmarks-changed", (event) => {
      setBookmarks(event.payload);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  return bookmarks;
}
