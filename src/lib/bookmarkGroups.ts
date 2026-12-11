import { Bookmark } from "./ipcApi";

export interface BookmarkGroup {
  site: string;
  bookmarks: Bookmark[];
}

export function siteOf(url: string): string {
  try {
    const host = new URL(url).host;
    return host.replace(/^www\./i, "") || url;
  } catch {
    return url;
  }
}

export function groupBookmarksBySite(bookmarks: Bookmark[]): BookmarkGroup[] {
  const bySite = new Map<string, Bookmark[]>();
  for (const bookmark of bookmarks) {
    const site = siteOf(bookmark.url);
    const existing = bySite.get(site);
    if (existing) existing.push(bookmark);
    else bySite.set(site, [bookmark]);
  }

  const groups: BookmarkGroup[] = [];
  for (const [site, list] of bySite) {
    groups.push({
      site,
      bookmarks: [...list].sort((a, b) => b.createdAt - a.createdAt),
    });
  }
  return groups.sort((a, b) => b.bookmarks[0].createdAt - a.bookmarks[0].createdAt);
}
