import { addBookmark, setBookmarkFolder } from "./ipcApi";

export interface TabBookmarkedDetail {
  title: string;
  folderId: string | null;
}

export const TAB_DRAG_EVENT = "drift:tab-drag";
export const TAB_BOOKMARKED_EVENT = "drift:tab-bookmarked";

export function saveTabAsBookmark(tab: { url: string; title: string; incognito: boolean } | undefined, folderId: string | null): void {
  if (!tab || tab.incognito || !/^https?:/i.test(tab.url)) return;
  const title = tab.title || tab.url;
  void addBookmark(tab.url, title)
    .then(() => (folderId ? setBookmarkFolder([tab.url], folderId) : undefined))
    .then(() => window.dispatchEvent(new CustomEvent<TabBookmarkedDetail>(TAB_BOOKMARKED_EVENT, { detail: { title, folderId } })))
    .catch(() => undefined);
}
