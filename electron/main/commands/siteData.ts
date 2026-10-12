import type { Cookie } from "electron";
import type { BrowserEngine } from "../engine/BrowserEngine";
import type { DownloadsStore } from "../downloads/storage";
import type { HistoryStore } from "../history/storage";
import { bool, noArgs, record, str } from "../ipc/validate";

// Port of src-tauri/src/commands/site_data.rs and clear_browsing_data in commands/privacy.rs.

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
  /** Seconds since the epoch, or null for a session cookie. */
  expires: number | null;
  secure: boolean;
  httpOnly: boolean;
}

export const normaliseHost = (domain: string): string => domain.replace(/^\.+/, "").toLowerCase();

/** A cookie for `domain` applies to `host`: the same host, or (with parents) a parent domain of it. */
export function cookieApplies(domain: string, host: string, withParents: boolean): boolean {
  return domain === host || (withParents && domain.includes(".") && host.endsWith(`.${domain}`));
}

/** `a.b.example.com` -> `b.example.com`; null once only a registrable-looking pair is left. */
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

/** One row per host, the biggest first. `bytes` is what the cookies take as text. */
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

/** How far back a range reaches, in milliseconds; null for everything. */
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

/** The http and https origin of every address, once each. */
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
      /* not an address */
    }
  }
  return [...out];
}

/** Page text indexed for history search follows history: the app wires its index in here. */
export interface HistoryDependents {
  clearIndex(sinceMs: number | null): void;
}

const ESTIMATE_SCRIPT = `(function () {
  var report = function (usage) { try { window.__TAURI__.core.invoke('plugin:page-bridge|report_storage_estimate', { usage: usage }); } catch (e) {} };
  try {
    if (navigator.storage && navigator.storage.estimate) {
      navigator.storage.estimate().then(function (e) { report(typeof e.usage === 'number' ? e.usage : -1); }, function () { report(-1); });
    } else { report(-1); }
  } catch (e) { report(-1); }
})();`;

const CLEAR_SCRIPT = `(function () {
  var done = function () {
    try {
      if (navigator.storage && navigator.storage.estimate) {
        navigator.storage.estimate().then(function (e) {
          window.__TAURI__.core.invoke('plugin:page-bridge|report_storage_estimate', { usage: typeof e.usage === 'number' ? e.usage : -1 });
        });
      }
    } catch (e) {}
  };
  try { localStorage.clear(); } catch (e) {}
  try { sessionStorage.clear(); } catch (e) {}
  var pending = [];
  try {
    if (window.caches && caches.keys) {
      pending.push(caches.keys().then(function (keys) { return Promise.all(keys.map(function (k) { return caches.delete(k); })); }));
    }
  } catch (e) {}
  try {
    if (indexedDB.databases) {
      pending.push(indexedDB.databases().then(function (dbs) {
        return Promise.all(dbs.map(function (db) {
          return new Promise(function (resolve) {
            if (!db.name) return resolve();
            var request = indexedDB.deleteDatabase(db.name);
            request.onsuccess = request.onerror = request.onblocked = function () { resolve(); };
          });
        }));
      }));
    }
  } catch (e) {}
  Promise.all(pending).then(done, done);
})();`;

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

  /** Where a cookie lives, as the URL the cookie API wants to address it by. */
  const urlOf = (domain: string, path: string, secure: boolean) => `${secure ? "https" : "http"}://${normaliseHost(domain)}${path || "/"}`;

  engine.commands.register("list_site_data", { allow: from, validate: noArgs, handler: async () => aggregate(await allCookies()) });

  engine.commands.register("list_site_cookies", {
    allow: from,
    validate: (raw) => ({ host: normaliseHost(str(record(raw).host, 512)) }),
    handler: async (a) =>
      (await allCookies())
        .filter((c) => normaliseHost(c.domain) === a.host)
        .sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0)),
  });

  engine.commands.register("clear_site_cookies", {
    allow: from,
    validate: (raw) => ({ host: normaliseHost(str(record(raw).host, 512)), withParents: record(raw).withParents === true }),
    handler: async (a) => {
      let removed = 0;
      for (const c of await session().cookies.get({})) {
        if (!cookieApplies(normaliseHost(c.domain ?? ""), a.host, a.withParents)) continue;
        await session().cookies.remove(urlOf(c.domain ?? "", c.path ?? "/", !!c.secure), c.name);
        removed++;
      }
      return removed;
    },
  });

  engine.commands.register("delete_site_cookie", {
    allow: from,
    validate: (raw) => ({ host: normaliseHost(str(record(raw).host, 512)), name: str(record(raw).name, 4096), path: str(record(raw).path, 4096) }),
    handler: async (a) => {
      const hit = (await session().cookies.get({})).find((c) => normaliseHost(c.domain ?? "") === a.host && c.name === a.name && (c.path ?? "/") === a.path);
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
      try {
        await session().cookies.set({
          url: urlOf(a.domain, a.path, a.secure),
          name: a.name,
          value: a.value,
          domain: a.domain,
          path: a.path,
          secure: a.secure,
          httpOnly: a.httpOnly,
          ...(a.expires !== null ? { expirationDate: a.expires } : {}),
        });
      } catch {
        throw new Error("that cookie could not be created – check the name and domain");
      }
    },
  });

  // ---- what a site keeps in the page itself (local storage, caches, databases) --------------

  /** A regular tab on `host` or one of its subdomains: the data can only be reached from inside it. */
  const tabOn = (host: string) => {
    for (const w of engine.windows.all()) {
      for (const t of engine.tabs.list(w.id)) {
        const h = hostOfUrl(t.url);
        if (!t.incognito && h && (h === host || h.endsWith(`.${host}`))) return t;
      }
    }
    return undefined;
  };

  engine.scripts.handle("report_storage_estimate", (ctx, args) => {
    const tab = engine.tabs.get(ctx.tabId);
    const reporting = tab ? hostOfUrl(tab.url) : null;
    if (!reporting) return;
    const usage = typeof args.usage === "number" ? args.usage : -1;
    engine.broadcast("site-storage-estimate", { host: parentHost(reporting) ?? reporting, usage: usage < 0 ? null : usage });
  });

  engine.commands.register("request_site_storage_estimate", {
    allow: from,
    validate: (raw) => ({ host: normaliseHost(str(record(raw).host, 512)) }),
    handler: (a) => {
      const tab = tabOn(a.host);
      if (tab) void engine.tabs.webContentsOf(tab.id)?.executeJavaScript(ESTIMATE_SCRIPT).catch(() => undefined);
    },
  });

  engine.commands.register("request_site_storage_clear", {
    allow: from,
    validate: (raw) => ({ host: normaliseHost(str(record(raw).host, 512)) }),
    handler: (a) => {
      const tab = tabOn(a.host);
      if (!tab) throw new Error("Open the site in a tab first – its stored data can only be cleared from inside it.");
      void engine.tabs.webContentsOf(tab.id)?.executeJavaScript(CLEAR_SCRIPT).catch(() => undefined);
    },
  });

  // ---- "Clear browsing data" -------------------------------------------------------------------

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

      if (a.kinds.includes("history")) {
        // The text of the pages goes with them, so it is not searchable after the history is gone.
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
      // The engine can clear by site but not by time. For a time range, what counts as "made in that
      // time" is the sites visited in it; for everything, no such narrowing is needed.
      const visited = since === null ? null : visitedOrigins(history.recent(undefined, Number.MAX_SAFE_INTEGER).filter((h) => h.visitedAt >= since).map((h) => h.url));
      if (a.kinds.includes("cache")) await ses.clearData({ dataTypes: ["cache"] }); // only a cache: clearing all of it is harmless
      if (a.kinds.includes("cookies")) {
        await ses.clearData({ dataTypes: ["cookies"], ...(visited ? { origins: visited, originMatchingMode: "third-parties-included" as const } : {}) });
      }
      if (a.kinds.includes("site-data")) {
        const dataTypes = ["backgroundFetch", "fileSystems", "indexedDB", "localStorage", "serviceWorkers", "webSQL"] as const;
        if (!visited || visited.length > 0) await ses.clearData({ dataTypes: [...dataTypes], ...(visited ? { origins: visited } : {}) });
      }
    },
  });
}
