import { useEffect, useState } from "react";
import { listen } from "./events";
import { listSavedArticles, SavedArticle } from "./ipcApi";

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
