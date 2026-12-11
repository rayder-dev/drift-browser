import { app, type WebContents } from "electron";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ERROR_PAGE, errorPageTarget, errorPageUrl } from "../../shared/internalPages";
import { reportedPalette } from "../commands/appearance";
import { registerDynamicPage } from "../app-protocol";
import type { TabInfo } from "../../shared/ipc";
import type { BrowserEngine } from "../engine/BrowserEngine";
import type { SettingsStore } from "../settings/settings";
import { CRASHED, describeNetError, isDroppedConnection, isProceedableCert, isProceedableCertEvent } from "./describe";
import { GAME_REPORT_HOST, PROCEED_HOST, renderErrorPage } from "./render";

const DROPPED_RETRY_DELAYS_MS = [800, 2500] as const;
const SETTLE_MS = 60;
const UNRESPONSIVE_EVERY_MS = 30_000;
const GAME_BEST_LIMIT = 99_999;

let logoCache: string | null = null;
function logo(): string {
  if (logoCache === null) {
    try {
      logoCache = fs.readFileSync(path.join(__dirname, "assets", "icons", "drift-256.png")).toString("base64");
    } catch {
      logoCache = "";
    }
  }
  return logoCache;
}

interface Shown {
  url: string;
  code: string;
}

export function installErrorPages(engine: BrowserEngine, settings: SettingsStore): void {
  const shown = new Map<string, Shown>();
  const retries = new Map<string, { url: string; count: number }>();
  const reportedAt = new Map<string, number>();
  const ALLOW_MS = 10 * 60_000;
  const allowedHosts = new Map<string, number>();

  registerDynamicPage("error.html", (url) => {
    const target = errorPageTarget(url.href);
    if (!target) return new Response("not found", { status: 404 });
    const nonce = randomBytes(16).toString("base64");
    const s = settings.get();
    const crashed = target.kind === "crash";
    const html = renderErrorPage({
      url: target.url,
      failure: crashed ? CRASHED : describeNetError(target.code),
      code: crashed ? "" : target.code,
      russian: settings.resolvedUiLanguage() === "ru",
      best: s.offlineGameBest,
      sound: s.offlineGameSound,
      palette: reportedPalette(),
      nonce,
      logo: logo(),
    });
    return new Response(html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      },
    });
  });

  app.on("certificate-error", (event, _wc, url, error, _certificate, callback) => {
    let host: string;
    try {
      host = new URL(url).host;
    } catch {
      return;
    }
    const until = allowedHosts.get(host);
    if (until !== undefined && until < Date.now()) allowedHosts.delete(host);
    if (until !== undefined && until >= Date.now() && isProceedableCertEvent(error)) {
      event.preventDefault();
      callback(true);
    }
  });

  const show = (wc: WebContents, tabId: string, failedUrl: string, code: string, kind: "net" | "crash" = "net") => {
    if (wc.isDestroyed()) return;
    shown.set(tabId, { url: failedUrl, code });
    void wc.loadURL(errorPageUrl(failedUrl, code, kind)).catch(() => undefined);
  };

  engine.tabs.onView((wc, info) => attach(wc, info));
  engine.tabs.on("closed", (id) => {
    shown.delete(id);
    retries.delete(id);
    reportedAt.delete(id);
  });

  function attach(wc: WebContents, info: TabInfo): void {
    wc.on("did-fail-load", (_event, errorCode, description, failedUrl, isMainFrame) => {
      if (!isMainFrame || errorCode === -3 || wc.isDestroyed() || !/^https?:\/\//i.test(failedUrl)) return;
      const code = /^ERR_[A-Z0-9_]+$/.test(description) ? description : "";

      if (isDroppedConnection(code)) {
        const previous = retries.get(info.id);
        const count = previous?.url === failedUrl ? previous.count : 0;
        const delay = DROPPED_RETRY_DELAYS_MS[count];
        if (delay !== undefined) {
          retries.set(info.id, { url: failedUrl, count: count + 1 });
          setTimeout(() => {
            if (!wc.isDestroyed() && retries.get(info.id)?.url === failedUrl) void wc.loadURL(failedUrl).catch(() => undefined);
          }, delay).unref();
          return;
        }
      }
      retries.delete(info.id);

      setTimeout(() => {
        if (!wc.isDestroyed() && !wc.isLoading()) show(wc, info.id, failedUrl, code);
      }, SETTLE_MS).unref();
    });

    wc.on("did-start-navigation", (_event, url, _inPlace, isMainFrame) => {
      if (isMainFrame && retries.get(info.id) && retries.get(info.id)?.url !== url) retries.delete(info.id);
    });

    wc.on("did-navigate", (_event, url) => {
      const target = errorPageTarget(url);
      if (!target) {
        shown.delete(info.id);
        retries.delete(info.id);
        return;
      }
      const history = wc.navigationHistory;
      const at = history.getActiveIndex();
      if (at > 0) {
        const previous = history.getEntryAtIndex(at - 1);
        if (previous && (previous.url.startsWith("chrome-error:") || previous.url === target.url)) history.removeEntryAtIndex(at - 1);
      }
    });

    wc.on("will-navigate", (event, navigationUrl) => {
      let url: URL;
      try {
        url = new URL(navigationUrl);
      } catch {
        return;
      }
      if (url.hostname !== GAME_REPORT_HOST && url.hostname !== PROCEED_HOST) return;
      event.preventDefault();
      const current = shown.get(info.id);
      if (!current || !wc.getURL().startsWith(ERROR_PAGE)) return;
      if (url.hostname === GAME_REPORT_HOST) {
        const best = Number(url.searchParams.get("best"));
        if (Number.isFinite(best) && best > settings.get().offlineGameBest && best <= GAME_BEST_LIMIT) settings.update({ offlineGameBest: Math.floor(best) });
        const sound = url.searchParams.get("sound");
        if (sound === "0" || sound === "1") settings.update({ offlineGameSound: sound === "1" });
        return;
      }
      const target = url.searchParams.get("u");
      if (target === current.url && isProceedableCert(current.code)) {
        try {
          allowedHosts.set(new URL(target).host, Date.now() + ALLOW_MS);
        } catch {
          return;
        }
        void wc.loadURL(target).catch(() => undefined);
      }
    });

    wc.on("render-process-gone", (_event, details) => {
      if (details.reason === "clean-exit" || wc.isDestroyed()) return;
      const failedUrl = errorPageTarget(wc.getURL())?.url ?? info.url;
      if (!/^https?:\/\//i.test(failedUrl)) return;
      show(wc, info.id, failedUrl, "", "crash");
    });

    wc.on("unresponsive", () => {
      const now = Date.now();
      if (now - (reportedAt.get(info.id) ?? 0) < UNRESPONSIVE_EVERY_MS) return;
      reportedAt.set(info.id, now);
      const windowId = engine.tabs.windowIdOf(info.id);
      if (windowId) engine.windows.get(windowId)?.send("tab-unresponsive", { id: info.id });
    });
  }
}
