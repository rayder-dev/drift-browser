import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";

export type LinkStatus = "ok" | "gone" | "unclear" | "unreachable";

export interface LinkCheckResult {
  id: string;
  url: string;
  title: string;
  status: LinkStatus;
  httpStatus: number | null;
}

const CONCURRENCY = 8;
const TIMEOUT_MS = 10_000;
const MAX_CHECKED = 2000;

export function classify(status: number): LinkStatus {
  if (status === 404 || status === 410) return "gone";
  if (status >= 200 && status <= 399) return "ok";
  return "unclear";
}

const v4Private = (ip: string) => {
  const [a, b] = ip.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
};

export function isDisallowedHost(host: string): boolean {
  const name = host.replace(/\.$/, "").toLowerCase().replace(/^\[|\]$/g, "");
  if (name === "localhost" || name.endsWith(".localhost")) return true;
  const kind = net.isIP(name);
  if (kind === 4) return v4Private(name);
  if (kind === 6) {
    const groups = expandV6(name);
    if (groups === null) return true;
    const zeros = (from: number, to: number) => groups.slice(from, to).every((g) => g === 0);
    const embedded =
      (zeros(0, 5) && groups[5] === 0xffff) || zeros(0, 6) || (groups[0] === 0x64 && groups[1] === 0xff9b && zeros(2, 6));
    if (embedded) return v4Private(`${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`);
    if (groups[0] === 0x2002) return v4Private(`${groups[1] >> 8}.${groups[1] & 255}.${groups[2] >> 8}.${groups[2] & 255}`);
    const first = groups[0];
    return name === "::" || zeros(0, 7) || (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
  }
  return false;
}

function expandV6(address: string): number[] | null {
  let text = address;
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted) {
    const parts = dotted[1].split(".").map(Number);
    if (parts.some((p) => p > 255)) return null;
    text = text.slice(0, -dotted[1].length) + ((parts[0] << 8) | parts[1]).toString(16) + ":" + ((parts[2] << 8) | parts[3]).toString(16);
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] === "" ? [] : halves[0].split(":");
  const tail = halves.length === 2 && halves[1] !== "" ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail].map((g) => parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

const guardedLookup: net.LookupFunction = (hostname, options, callback) => {
  dns
    .lookup(hostname, { all: true })
    .then((found) => {
      if (found.length === 0 || found.some((a) => isDisallowedHost(a.address))) {
        callback(new Error("that name points at this computer or a private network") as NodeJS.ErrnoException, "", 0);
        return;
      }
      if (options.all) callback(null, found);
      else callback(null, found[0].address, found[0].family);
    })
    .catch((e: NodeJS.ErrnoException) => callback(e, "", 0));
};

const guardedFetch = ((input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = new URL(String(input));
  const lib = url.protocol === "https:" ? https : http;
  return new Promise<Response>((resolve, reject) => {
    const request = lib.request(
      url,
      { method: init?.method ?? "GET", lookup: guardedLookup, headers: init?.headers as Record<string, string> | undefined, signal: init?.signal ?? undefined, timeout: TIMEOUT_MS },
      (res) => {
        const code = res.statusCode ?? 0;
        res.destroy();
        resolve(new Response(null, { status: code >= 200 && code <= 599 ? code : 502 }));
      },
    );
    request.on("timeout", () => request.destroy(new Error("timed out")));
    request.on("error", reject);
    request.end();
  });
}) as typeof fetch;

async function checkOne(url: string, fetchImpl: typeof fetch): Promise<{ status: LinkStatus; httpStatus: number | null }> {
  const ask = (method: "HEAD" | "GET") => fetchImpl(url, { method, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS), headers: { "user-agent": "Drift (link check)" } });
  try {
    let res = await ask("HEAD");
    if (res.status === 405 || res.status === 501) res = await ask("GET");
    const code = res.type === "opaqueredirect" ? 302 : res.status;
    return { status: classify(code), httpStatus: code };
  } catch {
    return { status: "unreachable", httpStatus: null };
  }
}

const ORDER: Record<LinkStatus, number> = { gone: 0, unreachable: 1, unclear: 2, ok: 3 };

export async function checkAll(bookmarks: readonly (readonly [string, string, string])[], fetchImpl: typeof fetch = guardedFetch): Promise<LinkCheckResult[]> {
  const queue = bookmarks
    .slice(0, MAX_CHECKED)
    .filter(([, url]) => /^https?:\/\//i.test(url))
    .filter(([, url]) => {
      try {
        return !isDisallowedHost(new URL(url).hostname);
      } catch {
        return false;
      }
    });
  const results: LinkCheckResult[] = [];
  let next = 0;
  const worker = async () => {
    while (next < queue.length) {
      const [id, url, title] = queue[next++];
      const r = await checkOne(url, fetchImpl);
      results.push({ id, url, title, status: r.status, httpStatus: r.httpStatus });
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
  return results.sort((a, b) => ORDER[a.status] - ORDER[b.status]);
}
