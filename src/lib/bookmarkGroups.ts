import { Bookmark } from "./tauriApi";

/**
 * Bookmarks bucketed by the site they belong to.
 *
 * Grouping is derived, not stored: a bookmark's site is read off its URL, so
 * there is nothing to migrate, nothing to file by hand, and no way for a
 * bookmark to end up in the "wrong" folder. Both the bookmarks bar and the
 * bookmarks page group through this one function so a site's bookmarks are
 * bucketed identically in each.
 */
export interface BookmarkGroup {
  /** Grouping key, also used as the display label. */
  site: string;
  /** Newest first, matching how the flat list used to be ordered. */
  bookmarks: Bookmark[];
}

/**
 * The site a bookmark belongs to: its host, minus a leading `www.`.
 *
 * Deliberately the host and not the registrable domain (`example.co.uk` and
 * friends can't be derived without shipping a public-suffix list, and
 * guessing "last two labels" quietly merges unrelated sites under every
 * multi-part TLD). The practical consequence is that `docs.example.com` and
 * `example.com` are separate groups — which is also how a user who
 * bookmarked 100 pages on one docs subdomain would expect them to be filed.
 *
 * A URL that can't be parsed groups under itself, so it still appears
 * exactly once rather than vanishing.
 */
export function siteOf(url: string): string {
  try {
    const host = new URL(url).host;
    return host.replace(/^www\./i, "") || url;
  } catch {
    return url;
  }
}

/**
 * Groups `bookmarks` by site, newest bookmark first inside each group and
 * groups ordered by their own newest bookmark — so the ordering a flat,
 * newest-first list had is preserved at both levels and adding a bookmark
 * moves its site to the top rather than shuffling everything.
 */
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
