import type { Cookie, WebContents } from "electron";
import type { BrowserEngine } from "../engine/BrowserEngine";
import type { DownloadsStore } from "../downloads/storage";
import type { HistoryStore } from "../history/storage";
import { bool, noArgs, record, str } from "../ipc/validate";

export interface SiteData {
  host: string;
  cookies: number;
  bytes: number;
  persistent: number;
}

export interface SiteCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number | null;
  secure: boolean;
  httpOnly: boolean;
}

export const normaliseHost = (domain: string): string => domain.replace(/^\.+/, "").toLowerCase();

export function cookieApplies(domain: string, host: string, withParents: boolean): boolean {
  return domain === host || (withParents && domain.includes(".") && host.endsWith(`.${domain}`));
}

export function parentHost(host: string): string | null {
  const labels = host.split(".");
  return labels.length <= 2 ? null : labels.slice(1).join(".");
}

export function toSiteCookie(c: Cookie): SiteCookie {
  return {
    name: c.name,
    value: c.value,
    domain: c.domain ?? "",
    path: c.path ?? "/",
    expires: c.session || c.expirationDate === undefined ? null : c.expirationDate,
    secure: !!c.secure,
    httpOnly: !!c.httpOnly,
  };
}

export interface CookieEdit {
  domain: string;
  name: string;
  value: string;
  path: string;
  expires: number | null;
  secure: boolean;
  httpOnly: boolean;
}

export function cookieToSet(a: CookieEdit, replaced: Pick<Cookie, "sameSite"> | undefined): Electron.CookiesSetDetails {
  const hostOnly = !a.domain.startsWith(".");
  const sameSite = replaced?.sameSite && replaced.sameSite !== "unspecified" ? replaced.sameSite : undefined;
  return {
    url: `${a.secure ? "https" : "http"}://${normaliseHost(a.domain)}${a.path || "/"}`,
    name: a.name,
    value: a.value,
    ...(hostOnly ? {} : { domain: a.domain }),
    path: a.path,
    secure: a.secure,
    httpOnly: a.httpOnly,
    ...(a.expires !== null ? { expirationDate: a.expires } : {}),
    ...(sameSite ? { sameSite } : {}),
  };
}

export function aggregate(cookies: SiteCookie[]): SiteData[] {
  const byHost = new Map<string, SiteData>();
  for (const c of cookies) {
    const host = normaliseHost(c.domain);
    const row = byHost.get(host) ?? { host, cookies: 0, bytes: 0, persistent: 0 };
    row.cookies++;
    row.bytes += c.name.length + c.value.length + c.domain.length + c.path.length;
    if (c.expires !== null) row.persistent++;
    byHost.set(host, row);
  }
  return [...byHost.values()].sort((a, b) => b.bytes - a.bytes || (a.host < b.host ? -1 : a.host > b.host ? 1 : 0));
}

export type ClearDataKind = "history" | "downloads" | "cookies" | "cache" | "site-data";
export type ClearDataRange = "hour" | "day" | "week" | "month" | "all";
const KINDS: readonly string[] = ["history", "downloads", "cookies", "cache", "site-data"];
const RANGES: readonly string[] = ["hour", "day", "week", "month", "all"];

export function rangeMs(range: ClearDataRange): number | null {
  switch (range) {
    case "hour":
      return 3_600_000;
    case "day":
      return 86_400_000;
    case "week":
      return 7 * 86_400_000;
    case "month":
      return 30 * 86_400_000;
    default:
      return null;
  }
}

export function visitedOrigins(urls: string[]): string[] {
  const out = new Set<string>();
  for (const u of urls) {
    try {
      const p = new URL(u);
      if (p.protocol === "http:" || p.protocol === "https:") {
        out.add(`http://${p.host}`);
        out.add(`https://${p.host}`);
      }
    } catch {
      void 0;
    }
  }
  return [...out];
}

export interface HistoryDependents {
  clearIndex(sinceMs: number | null): void;
}

const STORAGE_TYPES = ["backgroundFetch", "cache", "fileSystems", "indexedDB", "localStorage", "serviceWorkers", "webSQL"] as const;
const MAX_STORAGE_ORIGINS = 128;

const CLEAR_SCRIPT = `(function () { try { sessionStorage.clear(); } catch (e) {} })();`;

const hostOfUrl = (url: string): string | null => {
  try {
    return new URL(url).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
};

export function registerSiteDataCommands(
  engine: BrowserEngine,
  history: HistoryStore,
  downloads: DownloadsStore,
  dependents: HistoryDependents,
  discardPartials: (entries: ReturnType<DownloadsStore["list"]>) => void,
): void {
  const from = ["chrome", "overlay", "internal"] as const;
  const session = () => engine.sessions.get({ kind: "regular" });
  const allCookies = async () => (await session().cookies.get({})).map(toSiteCookie);

  const urlOf = (domain: string, path: string, secure: boolean) => `${secure ? "https" : "http"}://${normaliseHost(domain)}${path || "/"}`;

  engine.commands.register("list_site_data", { allow: from, validate: noArgs, handler: async () => aggregate(await allCookies()) });

  const sessionFor = (tabId: string | undefined): Electron.Session => {
    if (tabId !== undefined && engine.tabs.get(tabId)?.incognito) {
      const wc = engine.tabs.webContentsOf(tabId);
      if (!wc || wc.isDestroyed()) throw new Error("that private tab has no page now");
      return wc.session;
    }
    return session();
  };
  const tabArg = (raw: unknown): string | undefined => {
    const t = record(raw).tabId;
    return t === undefined || t === null ? undefined : str(t, 64);
  };

  engine.commands.register("list_site_cookies", {
    allow: from,
    validate: (raw) => ({ host: normaliseHost(str(record(raw).host, 512)), tabId: tabArg(raw) }),
    handler: async (a) =>
      (await sessionFor(a.tabId).cookies.get({}))
        .map(toSiteCookie)
        .filter((c) => normaliseHost(c.domain) === a.host)
        .sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0)),
  });

  engine.commands.register("clear_site_cookies", {
    allow: from,
    validate: (raw) => ({ host: normaliseHost(str(record(raw).host, 512)), withParents: record(raw).withParents === true, tabId: tabArg(raw) }),
    handler: async (a) => {
      const ses = sessionFor(a.tabId);
      let removed = 0;
      for (const c of await ses.cookies.get({})) {
        if (!cookieApplies(normaliseHost(c.domain ?? ""), a.host, a.withParents)) continue;
        await ses.cookies.remove(urlOf(c.domain ?? "", c.path ?? "/", !!c.secure), c.name);
        removed++;
      }
      return removed;
    },
  });

  engine.commands.register("delete_site_cookie", {
    allow: from,
    validate: (raw) => {
      const r = record(raw);
      return {
        host: normaliseHost(str(r.host, 512)),
        name: str(r.name, 4096),
        path: str(r.path, 4096),
        domain: typeof r.domain === "string" ? r.domain.slice(0, 512) : undefined,
      };
    },
    handler: async (a) => {
      const hit = (await session().cookies.get({})).find(
        (c) => normaliseHost(c.domain ?? "") === a.host && c.name === a.name && (c.path ?? "/") === a.path && (a.domain === undefined || (c.domain ?? "") === a.domain),
      );
      if (!hit) return false;
      await session().cookies.remove(urlOf(hit.domain ?? "", hit.path ?? "/", !!hit.secure), hit.name);
      return true;
    },
  });

  engine.commands.register("save_site_cookie", {
    allow: from,
    validate: (raw) => {
      const r = record(raw);
      const expires = r.expires === null || r.expires === undefined ? null : r.expires;
      if (expires !== null && (typeof expires !== "number" || !Number.isFinite(expires))) throw new Error("expected an expiry time");
      return {
        domain: str(r.domain, 512).trim().toLowerCase(),
        name: str(r.name, 4096),
        value: str(r.value, 65_536),
        path: str(r.path, 4096).trim() || "/",
        expires: expires as number | null,
        secure: bool(r.secure),
        httpOnly: bool(r.httpOnly),
      };
    },
    handler: async (a) => {
      if (a.name.trim() === "") throw new Error("A cookie needs a name.");
      if (a.domain === "") throw new Error("A cookie needs a domain.");
      const replaced = (await session().cookies.get({})).find((c) => (c.domain ?? "") === a.domain && c.name === a.name && (c.path ?? "/") === a.path);
      try {
        await session().cookies.set(cookieToSet(a, replaced));
      } catch {
        throw new Error("that cookie could not be created – check the name and domain");
      }
    },
  });

  const tabsOn = (host: string) =>
    engine.tabs.all().filter((t) => {
      const h = hostOfUrl(t.url);
      return !t.incognito && !engine.tabs.isSuspended(t.id) && h !== null && (h === host || h.endsWith(`.${host}`));
    });

  const storageOrigins = (host: string): string[] => {
    const named = !/^\d+\.\d+\.\d+\.\d+$/.test(host) && !host.includes(":") && host !== "localhost" && host.includes(".");
    const origins = new Set([`https://${host}`, `http://${host}`, ...(named ? [`https://www.${host}`, `http://www.${host}`] : [])]);
    const add = (url: string) => {
      const h = hostOfUrl(url);
      if (!h || (h !== host && !h.endsWith(`.${host}`)) || origins.size >= MAX_STORAGE_ORIGINS) return;
      try {
        const o = new URL(url).origin;
        if (o.startsWith("http")) origins.add(o);
      } catch {
        void 0;
      }
    };
    for (const e of history.recent(undefined, Number.MAX_SAFE_INTEGER)) add(e.url);
    for (const t of tabsOn(host)) add(t.url);
    return [...origins].filter((o) => {
      try {
        return new URL(o).origin === o;
      } catch {
        return false;
      }
    });
  };

  let measuring: Promise<unknown> = Promise.resolve();
  const usageOf = (page: WebContents, origins: string[]): Promise<number | null> => {
    const run = async (): Promise<number | null> => {
      if (page.isDestroyed()) return null;
      const regular = session();
      if (page.session !== regular && (regular.storagePath === null || page.session.storagePath !== regular.storagePath)) return null;
      const dbg = page.debugger;
      const ours = !dbg.isAttached();
      try {
        if (ours) dbg.attach("1.3");
        let total = 0;
        let measured = 0;
        for (const origin of origins) {
          try {
            const r = (await dbg.sendCommand("Storage.getUsageAndQuota", { origin })) as { usage?: number };
            if (typeof r.usage === "number" && Number.isFinite(r.usage)) total += r.usage;
            measured++;
          } catch {
            void 0;
          }
        }
        return measured > 0 ? total : null;
      } catch {
        return null;
      } finally {
        if (ours && !page.isDestroyed() && dbg.isAttached()) dbg.detach();
      }
    };
    const next = measuring.then(run, run);
    measuring = next.catch(() => undefined);
    return next;
  };
  const reportUsage = async (page: WebContents, host: string) => {
    engine.broadcast("site-storage-estimate", { host, usage: await usageOf(page, storageOrigins(host)) });
  };

  engine.commands.register("request_site_storage_estimate", {
    allow: from,
    validate: (raw) => ({ host: normaliseHost(str(record(raw).host, 512)) }),
    handler: (a, ctx) => void reportUsage(ctx.sender, a.host),
  });

  engine.commands.register("request_site_storage_clear", {
    allow: from,
    validate: (raw) => ({ host: normaliseHost(str(record(raw).host, 512)) }),
    handler: async (a, ctx) => {
      if (a.host === "") throw new Error("no site to clear");
      await session().clearData({ dataTypes: [...STORAGE_TYPES], origins: storageOrigins(a.host) });
      for (const t of tabsOn(a.host)) void engine.tabs.webContentsOf(t.id)?.executeJavaScript(CLEAR_SCRIPT).catch(() => undefined);
      await reportUsage(ctx.sender, a.host);
    },
  });

  engine.commands.register("clear_browsing_data", {
    allow: from,
    validate: (raw) => {
      const r = record(raw);
      if (!Array.isArray(r.kinds) || !r.kinds.every((k) => KINDS.includes(k as string))) throw new Error("unknown kind of data");
      if (typeof r.range !== "string" || !RANGES.includes(r.range)) throw new Error("unknown range");
      return { kinds: r.kinds as ClearDataKind[], range: r.range as ClearDataRange };
    },
    handler: async (a) => {
      if (a.kinds.length === 0) return;
      const window = rangeMs(a.range);
      const since = window === null ? null : Date.now() - window;

      const visited = since === null ? null : visitedOrigins(history.recent(undefined, Number.MAX_SAFE_INTEGER).filter((h) => h.visitedAt >= since).map((h) => h.url));

      if (a.kinds.includes("history")) {
        if (since === null) history.clear();
        else history.clearSince(since);
        dependents.clearIndex(since);
        engine.broadcast("history-changed", null);
      }
      if (a.kinds.includes("downloads")) {
        const removed = since === null ? downloads.clear() : downloads.clearSince(since);
        discardPartials(removed);
        engine.broadcast("downloads-changed", null);
      }

      const ses = session();
      if (a.kinds.includes("cache")) await ses.clearData({ dataTypes: ["cache"] });
      if (a.kinds.includes("cookies") && (!visited || visited.length > 0)) {
        await ses.clearData({ dataTypes: ["cookies"], ...(visited ? { origins: visited, originMatchingMode: "third-parties-included" as const } : {}) });
      }
      if (a.kinds.includes("site-data")) {
        const dataTypes = ["backgroundFetch", "fileSystems", "indexedDB", "localStorage", "serviceWorkers", "webSQL"] as const;
        if (!visited || visited.length > 0) await ses.clearData({ dataTypes: [...dataTypes], ...(visited ? { origins: visited } : {}) });
      }
    },
  });
}
