/**
 * Deciding whether two URLs are "the same bookmark".
 *
 * Comparing the raw strings looked right until a URL carried a parameter the
 * site rewrites as you use it: bookmarking a YouTube video from a playlist
 * stores `…&index=8`, playing the next one makes it `…&index=9`, and from
 * then on the star reads as unbookmarked and clicking it files a second copy
 * of the same video. The same happens with every `utm_*`/`fbclid` tracking
 * tag a link arrives with.
 *
 * So comparison is done on a canonical form: the fragment and a fixed list
 * of known-volatile parameters removed, everything else left exactly as it
 * is. Deliberately conservative — an unknown parameter is assumed to matter,
 * because dropping one that identifies the page would make two genuinely
 * different pages collide, which is worse than a duplicate.
 *
 * Must stay in step with `canonical_url` in
 * `src-tauri/src/bookmarks/storage.rs`, which applies the same rule when
 * adding and removing.
 */

/** Parameters that change while the page stays the same. */
const VOLATILE_PARAMS = new Set([
  // Playlist/queue position — the case this was written for.
  "index",
  "start_radio",
  "rv",
  "pp",
  // Campaign and click tracking, added by whoever linked to the page.
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "gclid",
  "fbclid",
  "yclid",
  "igshid",
  "mc_cid",
  "mc_eid",
  "si",
  "feature",
  "ab_channel",
]);

/** The form two URLs are compared in. Not stored anywhere — bookmarks keep
 * the URL the user actually saved. */
export function canonicalBookmarkUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url.trim();
  }

  // A fragment addresses a place *within* a page, and no site changes which
  // page you're on with it alone.
  parsed.hash = "";
  for (const key of [...parsed.searchParams.keys()]) {
    if (VOLATILE_PARAMS.has(key.toLowerCase())) parsed.searchParams.delete(key);
  }
  // "example.com" and "example.com/" are the same page everywhere.
  if (parsed.pathname === "/") parsed.pathname = "";
  return parsed.toString().replace(/\?$/, "");
}

/** Whether `a` and `b` name the same bookmark target. */
export function isSameBookmarkTarget(a: string, b: string): boolean {
  return canonicalBookmarkUrl(a) === canonicalBookmarkUrl(b);
}
