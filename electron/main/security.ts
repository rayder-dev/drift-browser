import type { WebContents } from "electron";
import { APP_SCHEME, type PageKind } from "../shared/ipc";

/**
 * Page kind of a browser UI page from its URL, or null if the URL is not one of
 * ours. index.html is the window chrome, overlay.html the floating panel layer,
 * every other page is an internal page (settings, history, ...).
 */
export function pageKindOf(url: string): PageKind | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  // Not `u.origin`: Node's URL reports "null" for a custom scheme.
  if (u.protocol !== `${APP_SCHEME}:` || u.hostname !== "app") return null;
  const file = u.pathname.replace(/^\/+/, "") || "index.html";
  if (file === "index.html") return "chrome";
  if (file === "overlay.html") return "overlay";
  return file.endsWith(".html") ? "internal" : null;
}

/** Web content may only go to these schemes. Everything else is refused. */
const TAB_SCHEMES = new Set(["http:", "https:", "about:"]);

export function isAllowedTabUrl(url: string): boolean {
  try {
    return TAB_SCHEMES.has(new URL(url).protocol);
  } catch {
    return false;
  }
}

/** A UI page may never leave our own origin, whatever script asks. */
export function lockUiNavigation(wc: WebContents): void {
  wc.on("will-navigate", (e, url) => {
    if (!url.startsWith(`${APP_SCHEME}://`)) e.preventDefault();
  });
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
}

/** Restrictions for a tab's web content. `openInTab` receives window.open targets. */
export function lockTabNavigation(wc: WebContents, openInTab: (url: string) => void): void {
  wc.on("will-navigate", (e, url) => {
    if (!isAllowedTabUrl(url)) e.preventDefault();
  });
  wc.setWindowOpenHandler(({ url }) => {
    if (isAllowedTabUrl(url)) openInTab(url);
    return { action: "deny" };
  });
}
