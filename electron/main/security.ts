import type { WebContents } from "electron";
import { APP_SCHEME, type PageKind } from "../shared/ipc";
import { externalScheme } from "./lib/externalLinks";

export function pageKindOf(url: string): PageKind | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== `${APP_SCHEME}:` || u.hostname !== "app") return null;
  const file = u.pathname.replace(/^\/+/, "") || "index.html";
  if (file === "index.html") return "chrome";
  if (file === "overlay.html") return "overlay";
  return file.endsWith(".html") ? "internal" : null;
}

const TAB_SCHEMES = new Set(["http:", "https:"]);

export function isAllowedTabUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return TAB_SCHEMES.has(u.protocol) || (u.protocol === "about:" && (u.pathname === "blank" || u.pathname === "srcdoc"));
  } catch {
    return false;
  }
}

export interface WebLinkTargets {
  open(url: string): void;
  openInTab(url: string, background: boolean): void;
}

export function lockUiNavigation(wc: WebContents, web?: WebLinkTargets): void {
  wc.on("will-navigate", (e, url) => {
    if (!url.startsWith(`${APP_SCHEME}://`)) {
      e.preventDefault();
      if (web && isAllowedTabUrl(url) && !url.startsWith("about:")) web.open(url);
      return;
    }
    try {
      if (new URL(url).pathname !== new URL(wc.getURL()).pathname) e.preventDefault();
    } catch {
      e.preventDefault();
    }
  });
  wc.setWindowOpenHandler(({ url, disposition }) => {
    if (web && isAllowedTabUrl(url) && !url.startsWith("about:")) web.openInTab(url, disposition === "background-tab");
    return { action: "deny" };
  });
}

const POPUP_LIMIT = 4;
const POPUP_WINDOW_MS = 3000;

export interface PopupWindowOptions {
  icon?: string;
  external?: (url: string) => void;
}

export function lockTabNavigation(wc: WebContents, openInTab: (url: string, background: boolean) => void, popup?: PopupWindowOptions): void {
  wc.on("will-navigate", (e, url) => {
    if (isAllowedTabUrl(url)) return;
    e.preventDefault();
    if (popup?.external && externalScheme(url)) popup.external(url);
  });
  wc.on("will-redirect", (e, url) => {
    if (!isAllowedTabUrl(url)) e.preventDefault();
  });
  const opened: number[] = [];
  wc.setWindowOpenHandler(({ url, disposition, features }) => {
    const now = Date.now();
    while (opened.length > 0 && now - opened[0] > POPUP_WINDOW_MS) opened.shift();
    if (!isAllowedTabUrl(url)) {
      if (popup?.external && externalScheme(url)) popup.external(url);
      return { action: "deny" };
    }
    if (opened.length >= POPUP_LIMIT) return { action: "deny" };
    opened.push(now);
    if (popup && disposition === "new-window" && features.trim() !== "") {
      return {
        action: "allow",
        overrideBrowserWindowOptions: { ...(popup.icon ? { icon: popup.icon } : {}), autoHideMenuBar: true, backgroundColor: "#ffffff" },
      };
    }
    openInTab(url, disposition === "background-tab");
    return { action: "deny" };
  });
  wc.on("did-create-window", (child) => {
    const cwc = child.webContents;
    cwc.setWebRTCIPHandlingPolicy("default_public_interface_only");
    lockTabNavigation(cwc, openInTab, popup);
  });
}

export function requestFromWebPage(request: { headers: Headers; referrer?: string }): boolean {
  const fromWeb = (value: string | null | undefined): boolean => {
    if (!value) return false;
    try {
      const protocol = new URL(value).protocol;
      return protocol === "http:" || protocol === "https:";
    } catch {
      return false;
    }
  };
  return fromWeb(request.referrer) || fromWeb(request.headers.get("referer")) || fromWeb(request.headers.get("origin"));
}
