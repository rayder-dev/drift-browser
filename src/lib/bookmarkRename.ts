import { useEffect } from "react";
import { Bookmark, renameBookmark } from "./tauriApi";
import { t } from "../i18n";

/** A row asking its page for the rename box: the box belongs to the page (one
 * dialog for the whole list), the rows only say which bookmark. */
const RENAME_EVENT = "drift-bookmark-rename";

export function requestBookmarkRename(bookmark: Bookmark) {
  window.dispatchEvent(new CustomEvent(RENAME_EVENT, { detail: bookmark }));
}

/**
 * Answers `requestBookmarkRename` with the page's own prompt box (see
 * `useDialogs`) and saves what was typed.
 *
 * Cancelled, emptied or unchanged saves nothing: an empty name would leave a
 * blank chip on the bookmarks bar.
 */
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
