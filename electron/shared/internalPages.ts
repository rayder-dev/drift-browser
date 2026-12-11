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

export function resolveInternalPage(url: string, incognito = false): string | null {
  const plugin = /^browser:\/\/plugin\/([A-Za-z0-9_-]{1,64})$/.exec(url);
  if (plugin) return `drift-app://app/plugin-page.html?id=${plugin[1]}`;
  const m = /^browser:\/\/([a-z-]+)\/?([?#].*)?$/.exec(url);
  if (!m) return null;
  if (!Object.prototype.hasOwnProperty.call(PAGES, m[1])) return null;
  const file = PAGES[m[1]];
  if (!file) return null;
  let rest = m[2] ?? "";
  if (incognito && m[1] === "newtab") rest = rest.startsWith("?") ? `${rest}&incognito=1` : `?incognito=1${rest}`;
  return `drift-app://app/${file}${rest}`;
}

export const ERROR_PAGE = "drift-app://app/error.html";

export type ErrorPageKind = "net" | "crash";

export function errorPageUrl(failedUrl: string, code: string, kind: ErrorPageKind = "net"): string {
  return `${ERROR_PAGE}?${new URLSearchParams({ u: failedUrl, c: code, k: kind }).toString()}`;
}

export function errorPageTarget(url: string): { url: string; code: string; kind: ErrorPageKind } | null {
  if (url !== ERROR_PAGE && !url.startsWith(`${ERROR_PAGE}?`)) return null;
  let params: URLSearchParams;
  try {
    params = new URL(url).searchParams;
  } catch {
    return null;
  }
  const failed = params.get("u") ?? "";
  if (!/^https?:\/\//i.test(failed)) return null;
  const code = params.get("c") ?? "";
  return { url: failed, code: /^[A-Z0-9_]{0,64}$/.test(code) ? code : "", kind: params.get("k") === "crash" ? "crash" : "net" };
}

export function internalAddressOf(url: string): string | null {
  const plugin = /^drift-app:\/\/app\/plugin-page\.html\?id=([A-Za-z0-9_-]{1,64})(?:#.*)?$/.exec(url);
  if (plugin) return `browser://plugin/${plugin[1]}`;
  const m = /^drift-app:\/\/app\/([a-z-]+)\.html(?:[?#].*)?$/.exec(url);
  if (!m) return null;
  return Object.prototype.hasOwnProperty.call(PAGES, m[1]) ? `browser://${m[1]}` : null;
}
