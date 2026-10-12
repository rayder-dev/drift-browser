// The browser's own pages. `browser://<name>` is what the UI and the address bar
// show; each is a built HTML page served from drift-app://app/.
// Keep in step with the Vite inputs in vite.config.ts.

export const NEW_TAB_URL = "browser://newtab";

const PAGES: Record<string, string> = {
  newtab: "newtab.html",
  history: "history.html",
  bookmarks: "bookmarks.html",
  downloads: "downloads.html",
  plugins: "plugins.html",
  "adblock-stats": "adblock-stats.html",
  screenshot: "screenshot.html",
  permissions: "permissions.html",
  "saved-articles": "saved-articles.html",
  settings: "settings.html",
  hidden: "hidden.html",
};

/** drift-app:// address of a `browser://` page, or null if it is not one of ours. */
export function resolveInternalPage(url: string): string | null {
  const m = /^browser:\/\/([a-z-]+)\/?$/.exec(url);
  if (!m) return null;
  const file = PAGES[m[1]];
  return file ? `drift-app://app/${file}` : null;
}

/** Inverse, so a tab showing drift-app://app/settings.html reports browser://settings. */
export function internalAddressOf(url: string): string | null {
  const m = /^drift-app:\/\/app\/([a-z-]+)\.html$/.exec(url);
  if (!m) return null;
  return m[1] in PAGES ? `browser://${m[1]}` : null;
}
