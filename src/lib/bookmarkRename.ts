import { useEffect } from "react";
import { Bookmark, renameBookmark } from "./ipcApi";
import { t } from "../i18n";

const RENAME_EVENT = "drift-bookmark-rename";

export function requestBookmarkRename(bookmark: Bookmark) {
  window.dispatchEvent(new CustomEvent(RENAME_EVENT, { detail: bookmark }));
}

export function useBookmarkRename(
  prompt: (message: string, initial?: string) => Promise<string | null>,
) {
  useEffect(() => {
    const onRename = async (e: Event) => {
      const bookmark = (e as CustomEvent<Bookmark>).detail;
      const name = await prompt(t("Rename bookmark"), bookmark.title || bookmark.url);
      const next = name?.trim();
      if (!next || next === bookmark.title) return;
      void renameBookmark(bookmark.url, next);
    };
    window.addEventListener(RENAME_EVENT, onRename);
    return () => window.removeEventListener(RENAME_EVENT, onRename);
  }, [prompt]);
}
