import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { Failure } from "../downloads/failure";
import { Headers, JobRunner, fileNameFor, probe, type JobRequest } from "../downloads/jobs";
import type { DownloadManager } from "../downloads/manager";
import { MediaSniffer } from "../downloads/mediaSniffer";
import { uniqueDownloadPath } from "../downloads/safety";
import type { DownloadSource, DownloadsStore } from "../downloads/storage";
import { Tools } from "../downloads/tools";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { bool, record, str } from "../ipc/validate";
import type { SettingsStore } from "../settings/settings";

const UI = ["chrome", "overlay", "internal"] as const;
const FALLBACK_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

const httpUrl = (value: string): boolean => {
  try {
    const p = new URL(value).protocol;
    return p === "http:" || p === "https:";
  } catch {
    return false;
  }
};

export interface MediaDownloadDeps {
  store: DownloadsStore;
  manager: DownloadManager;
  settings: SettingsStore;
  toolsDir: string;
}

export function registerMediaDownloadCommands(engine: BrowserEngine, deps: MediaDownloadDeps): JobRunner {
  const sniffer = new MediaSniffer();
  const tools = new Tools(deps.toolsDir);
  const notify = (event: string, payload: unknown) => engine.broadcast(event, payload);
  const runner = new JobRunner({ store: deps.store, notify, tools, settings: () => deps.settings.get() });
  deps.manager.attachJobs(runner);
  app.on("before-quit", () => runner.stopAll());

  const toTabWindow = (tabId: string, event: string, payload: unknown) => {
    const windowId = engine.tabs.windowIdOf(tabId);
    if (windowId) engine.windows.get(windowId)?.send(event, payload);
  };

  engine.requests.onHeadersReceived((res) => {
    if (!res.webContents) return;
    const tab = engine.tabs.tabOf(res.webContents);
    if (!tab) return;
    if (res.statusCode !== 200 && res.statusCode !== 206) return;
    const first = (name: string) => res.responseHeaders[name]?.[0];
    const rawSize = res.statusCode === 206 ? first("content-range")?.split("/").pop() : first("content-length");
    const size = rawSize !== undefined && /^\s*\d+\s*$/.test(rawSize) ? Number(rawSize) : null;
    const seen = sniffer.observe(tab.id, {
      url: res.url,
      status: res.statusCode,
      contentType: first("content-type") ?? "",
      size,
      referer: res.sent.referer,
      origin: res.sent.origin,
      pageUrl: engine.tabs.get(tab.id)?.url ?? res.documentUrl,
    });
    if (seen) toTabWindow(tab.id, "media-sniffed", { tabId: tab.id, count: sniffer.count(tab.id) });
  });
  engine.tabs.on("navigated", (info, _w, { inPage }) => {
    if (!inPage && sniffer.clear(info.id)) toTabWindow(info.id, "media-sniffed", { tabId: info.id, count: 0 });
  });
  engine.tabs.on("closed", (id) => void sniffer.clear(id));

  const captureCookies = async (tabId: string, url: string): Promise<string> => {
    const wc = engine.tabs.webContentsOf(tabId);
    if (!wc || wc.isDestroyed()) return "";
    try {
      const cookies = await wc.session.cookies.get({ url });
      return cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    } catch {
      return "";
    }
  };
  const userAgentOf = (tabId: string): string => {
    const wc = engine.tabs.webContentsOf(tabId);
    return wc && !wc.isDestroyed() ? wc.session.getUserAgent() : FALLBACK_USER_AGENT;
  };

  engine.commands.register("get_tab_media", {
    allow: UI,
    validate: (raw) => ({ tabId: str(record(raw).tabId, 64) }),
    handler: (a) => sniffer.list(a.tabId),
  });

  engine.commands.register("probe_media", {
    allow: UI,
    validate: (raw) => ({ tabId: str(record(raw).tabId, 64), candidateId: str(record(raw).candidateId, 64) }),
    handler: async (a) => {
      const candidate = sniffer.get(a.tabId, a.candidateId);
      if (!candidate) throw new Error("that stream is no longer on the page");
      const cookie = await captureCookies(a.tabId, candidate.url);
      return probe(candidate, new Headers(candidate.referer, candidate.origin, cookie, candidate.url));
    },
  });

  engine.commands.register("start_media_download", {
    allow: UI,
    validate: (raw) => {
      const r = record(record(raw).request);
      const opt = (v: unknown, max: number) => (v == null ? null : str(v, max));
      return {
        tabId: str(r.tabId, 64),
        candidateId: opt(r.candidateId, 64),
        variantUrl: opt(r.variantUrl, 8192),
        page: r.page == null ? false : bool(r.page),
        pageUrl: opt(r.pageUrl, 8192),
        title: opt(r.title, 1000),
        incognito: r.incognito == null ? false : bool(r.incognito),
      };
    },
    handler: async (a) => {
      let source: DownloadSource;
      let url: string;
      let referer: string | null = null;
      let origin: string | null = null;
      let candidatePage: string | null = null;
      let contentType = "";
      if (a.page) {
        if (!a.pageUrl) throw new Error("no page to download");
        source = "page";
        url = a.pageUrl;
      } else {
        if (!a.candidateId) throw new Error("no stream chosen");
        const candidate = sniffer.get(a.tabId, a.candidateId);
        if (!candidate) throw new Error("that stream is no longer on the page");
        source = candidate.kind;
        ({ url, referer, origin, contentType } = candidate);
        candidatePage = candidate.pageUrl;
      }
      if (!httpUrl(url)) throw new Error("only http and https addresses can be downloaded");

      const pageUrl = (a.pageUrl && httpUrl(a.pageUrl) ? a.pageUrl : null) ?? (candidatePage && httpUrl(candidatePage) ? candidatePage : null);
      const pageOrigin = (() => {
        try {
          const o = pageUrl ? new URL(pageUrl).origin : "";
          return o && o !== "null" ? o : null;
        } catch {
          return null;
        }
      })();
      referer ??= pageOrigin ? `${pageOrigin}/` : null;

      const directory = deps.settings.get().downloadDir || app.getPath("downloads");
      fs.mkdirSync(directory, { recursive: true });
      const underWay = new Set(
        deps.store
          .list()
          .filter((e) => e.state === "inProgress" || e.state === "paused" || e.state === "interrupted")
          .map((e) => e.path),
      );
      const dest = uniqueDownloadPath(directory, fileNameFor(a.title, url, source, contentType), underWay);
      const incognito = a.incognito || engine.tabs.get(a.tabId)?.incognito === true;
      const id = deps.store.start(url, path.basename(dest), dest, incognito);
      deps.store.setSource(id, source, pageUrl);
      notify("downloads-changed", null);

      if (source === "direct") {
        const wc = engine.tabs.webContentsOf(a.tabId);
        if (!wc || wc.isDestroyed()) {
          deps.store.setFailure(id, "network", "the tab is closed");
          deps.store.setState(id, "failed");
          notify("downloads-changed", null);
          throw Failure.network("the tab is closed");
        }
        deps.manager.adopt(url, id, dest);
        const headers: Record<string, string> = {};
        if (referer) headers.Referer = referer;
        if (origin) headers.Origin = origin;
        wc.downloadURL(url, { headers });
        return id;
      }

      const cookie = await captureCookies(a.tabId, url);
      const sameHost = (() => {
        try {
          return !!pageUrl && new URL(pageUrl).hostname === new URL(url).hostname;
        } catch {
          return false;
        }
      })();
      const pageCookie = pageUrl && !sameHost ? await captureCookies(a.tabId, pageUrl) : cookie;
      const request: JobRequest = {
        id,
        source,
        url,
        pageUrl,
        pageCookie,
        variantUrl: a.variantUrl,
        dest,
        headers: new Headers(referer, origin, cookie, url),
        userAgent: userAgentOf(a.tabId),
      };
      runner.start(request);
      return id;
    },
  });

  return runner;
}

export const toolsDirIn = (dataRoot: string): string => path.join(dataRoot, "tools");
