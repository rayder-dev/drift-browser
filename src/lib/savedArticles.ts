import { useEffect, useState } from "react";
import { listen } from "./events";
import { listSavedArticles, SavedArticle } from "./tauriApi";

/**
 * Live saved-articles list — same pattern as `lib/bookmarks.ts`'s
 * `useBookmarks`, kept in sync via the "saved-articles-changed" event every
 * save/remove/note-update command broadcasts.
 */
export function useSavedArticles() {
  const [articles, setArticles] = useState<SavedArticle[]>([]);

  useEffect(() => {
    listSavedArticles()
      .then(setArticles)
      .catch(() => {});

    const unlisten = listen("saved-articles-changed", () => {
      void listSavedArticles()
        .then(setArticles)
        .catch(() => {});
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  return articles;
}
