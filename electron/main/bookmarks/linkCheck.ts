import net from "node:net";

// Port of src-tauri/src/bookmarks/link_check.rs: "Check links" asks every bookmarked page once and
// reports the ones that are gone. It never talks to this computer or its network (see isDisallowedHost).

export type LinkStatus = "ok" | "gone" | "unclear" | "unreachable";

export interface LinkCheckResult {
  id: string;
  url: string;
  title: string;
  status: LinkStatus;
  httpStatus: number | null;
}

/** Requests in flight at once. */
const CONCURRENCY = 8;
const TIMEOUT_MS = 10_000;
/** At most this many bookmarks are checked in one run. */
const MAX_CHECKED = 2000;

/** Only two codes mean "gone"; a login wall, a rate limit or a server error is "unclear", not dead. */
export function classify(status: number): LinkStatus {
  if (status === 404 || status === 410) return "gone";
  if (status >= 200 && status <= 399) return "ok";
  return "unclear";
}

const v4Private = (ip: string) => {
  const [a, b] = ip.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
};

/**
 * A bookmark pointing at this computer, a private network or a link-local address is not requested: a
 * bookmarks file from somewhere else must not be able to make the browser probe the local network.
 */
export function isDisallowedHost(host: string): boolean {
  const name = host.replace(/\.$/, "").toLowerCase().replace(/^\[|\]$/g, "");
  if (name === "localhost" || name.endsWith(".localhost")) return true;
  const kind = net.isIP(name);
  if (kind === 4) return v4Private(name);
  if (kind === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(name);
    if (mapped) return v4Private(mapped[1]);
    const first = parseInt(name.split(":")[0] || "0", 16);
    return name === "::" || name === "::1" || (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
  }
  return false;
}

async function checkOne(url: string, fetchImpl: typeof fetch): Promise<{ status: LinkStatus; httpStatus: number | null }> {
  const ask = (method: "HEAD" | "GET") => fetchImpl(url, { method, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS), headers: { "user-agent": "Drift (link check)" } });
  try {
    let res = await ask("HEAD");
    // Some servers refuse HEAD; a GET then says what the page does.
    if (res.status === 405 || res.status === 501) res = await ask("GET");
    // A redirect is answered by the server, so it counts as alive (the response is not followed).
    const code = res.type === "opaqueredirect" ? 302 : res.status;
    return { status: classify(code), httpStatus: code };
  } catch {
    return { status: "unreachable", httpStatus: null };
  }
}

const ORDER: Record<LinkStatus, number> = { gone: 0, unreachable: 1, unclear: 2, ok: 3 };

/** Checks the web bookmarks (`[id, url, title]`) and returns the worst first. */
export async function checkAll(bookmarks: readonly (readonly [string, string, string])[], fetchImpl: typeof fetch = fetch): Promise<LinkCheckResult[]> {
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
