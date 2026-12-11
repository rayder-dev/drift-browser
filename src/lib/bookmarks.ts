import { useEffect, useState } from "react";
import { listen } from "./events";
import { Bookmark, getBookmarks } from "./ipcApi";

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
