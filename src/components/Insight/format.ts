import { getUiLanguage } from "../../i18n";
import type { NetRequest } from "./networkModel";

export function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes)) return "–";
  const lang = getUiLanguage();
  const units = lang === "ru" ? ["Б", "кБ", "МБ", "ГБ"] : ["B", "kB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (Math.abs(value) >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  const digits = unit === 0 ? 0 : value < 10 ? 1 : 0;
  return `${value.toLocaleString(lang, { maximumFractionDigits: digits, minimumFractionDigits: digits })} ${units[unit]}`;
}

export function formatMs(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return "–";
  const lang = getUiLanguage();
  const ru = lang === "ru";
  if (ms < 1) return `${ms.toLocaleString(lang, { maximumFractionDigits: 2 })} ${ru ? "мс" : "ms"}`;
  if (ms < 1000) return `${Math.round(ms)} ${ru ? "мс" : "ms"}`;
  if (ms < 60_000) return `${(ms / 1000).toLocaleString(lang, { maximumFractionDigits: 2 })} ${ru ? "с" : "s"}`;
  return `${(ms / 60_000).toLocaleString(lang, { maximumFractionDigits: 1 })} ${ru ? "мин" : "min"}`;
}

/** What Chrome's Network panel shows in its Name column: the last part of
 * the path, with the query, or the host for a bare origin. */
export function urlName(url: string): string {
  if (url.startsWith("data:")) return url.slice(0, 40);
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split("/").filter(Boolean);
    const last = segments[segments.length - 1];
    return (last ? decodeURIComponent(last) : parsed.host || url) + parsed.search;
  } catch {
    return url;
  }
}

export function urlPathLine(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.host + parsed.pathname.replace(/[^/]*$/, "");
  } catch {
    return "";
  }
}

/** `file.js:12` — a script position as a link label (lines are shown
 * one-based). */
export function locationLabel(url: string | undefined, line: number | undefined): string {
  const name = url ? urlName(url) || url : "";
  return line !== undefined ? `${name}:${line + 1}` : name;
}

export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
}

// ---- copying requests ------------------------------------------------------

/** Headers the browser adds itself; copying them into a command would be
 * wrong (`:authority`) or misleading. */
function copyableHeaders(r: NetRequest): [string, string][] {
  return Object.entries(r.requestHeaders).filter(([name]) => !name.startsWith(":") && name.toLowerCase() !== "content-length");
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function asCurl(r: NetRequest, postData?: string): string {
  const parts = [`curl ${shellQuote(r.url)}`];
  if (r.method !== "GET" && !(r.method === "POST" && postData)) parts.push(`-X ${r.method}`);
  for (const [name, value] of copyableHeaders(r)) parts.push(`-H ${shellQuote(`${name}: ${value}`)}`);
  if (postData) parts.push(`--data-raw ${shellQuote(postData)}`);
  if ((r.requestHeaders["accept-encoding"] ?? r.requestHeaders["Accept-Encoding"]) !== undefined) parts.push("--compressed");
  return parts.join(" \\\n  ");
}

export function asFetch(r: NetRequest, postData?: string): string {
  const init: Record<string, unknown> = {
    headers: Object.fromEntries(copyableHeaders(r).filter(([n]) => !/^(cookie|referer|user-agent|sec-|accept-encoding)/i.test(n))),
    referrer: r.requestHeaders.Referer ?? r.requestHeaders.referer,
    body: postData ?? null,
    method: r.method,
    mode: "cors",
    credentials: "include",
  };
  return `fetch(${JSON.stringify(r.url)}, ${JSON.stringify(init, null, 2)});`;
}

export function asPowerShell(r: NetRequest, postData?: string): string {
  const quote = (s: string) => `"${s.replace(/[`"$]/g, "`$&")}"`;
  const headers = copyableHeaders(r)
    .filter(([n]) => !/^(user-agent|host|connection)$/i.test(n))
    .map(([n, v]) => `  ${quote(n)}=${quote(v)}`)
    .join("\n");
  let command = `Invoke-WebRequest -UseBasicParsing -Uri ${quote(r.url)} \`\n-Method ${quote(r.method)} \`\n-Headers @{\n${headers}\n}`;
  if (postData) command += ` \`\n-Body ${quote(postData)}`;
  return command;
}

function headerList(headers: Record<string, string> | undefined) {
  return Object.entries(headers ?? {}).flatMap(([name, value]) =>
    String(value)
      .split("\n")
      .map((v) => ({ name, value: v })),
  );
}

/** The whole log as HTTP Archive 1.2 — what "Copy all as HAR" gives. */
export function asHar(requests: NetRequest[]): string {
  const entries = requests.map((r) => {
    const timing = r.timing;
    const total = r.endTime !== undefined ? (r.endTime - r.startTime) * 1000 : 0;
    const segment = (a: number, b: number) => (timing && a >= 0 && b >= 0 ? Math.max(0, b - a) : -1);
    let query: { name: string; value: string }[] = [];
    try {
      query = [...new URL(r.url).searchParams].map(([name, value]) => ({ name, value }));
    } catch {
      /* not a URL with a query */
    }
    const contentType = r.requestHeaders["Content-Type"] ?? r.requestHeaders["content-type"] ?? "";
    return {
      startedDateTime: new Date(r.wallTime * 1000).toISOString(),
      time: total,
      request: {
        method: r.method,
        url: r.url,
        httpVersion: r.protocol ?? "",
        headers: headerList(r.requestHeaders),
        queryString: query,
        cookies: [],
        headersSize: -1,
        bodySize: r.postData ? r.postData.length : 0,
        ...(r.postData ? { postData: { mimeType: contentType, text: r.postData } } : {}),
      },
      response: {
        status: r.status ?? 0,
        statusText: r.statusText ?? r.errorText ?? "",
        httpVersion: r.protocol ?? "",
        headers: headerList(r.responseHeaders),
        cookies: [],
        content: { size: r.resourceSize, mimeType: r.mimeType ?? "x-unknown" },
        redirectURL: r.redirectedTo ?? "",
        headersSize: -1,
        bodySize: r.transferSize,
      },
      cache: {},
      timings: {
        blocked: timing ? Math.max(0, Math.min(...[timing.dnsStart, timing.connectStart, timing.sendStart].filter((v: number) => v >= 0))) : -1,
        dns: timing ? segment(timing.dnsStart, timing.dnsEnd) : -1,
        connect: timing ? segment(timing.connectStart, timing.connectEnd) : -1,
        ssl: timing ? segment(timing.sslStart, timing.sslEnd) : -1,
        send: timing ? segment(timing.sendStart, timing.sendEnd) : 0,
        wait: timing ? segment(timing.sendEnd, timing.receiveHeadersEnd) : 0,
        receive:
          timing && r.endTime !== undefined
            ? Math.max(0, (r.endTime - timing.requestTime) * 1000 - timing.receiveHeadersEnd)
            : 0,
      },
      serverIPAddress: r.remoteAddress?.replace(/:\d+$/, "").replace(/^\[|\]$/g, "") ?? "",
    };
  });
  return JSON.stringify(
    { log: { version: "1.2", creator: { name: "Drift", version: "1" }, pages: [], entries } },
    null,
    2,
  );
}
