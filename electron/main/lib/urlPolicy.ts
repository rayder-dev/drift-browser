import { normalizeHost } from "./hosts";

// Port of the parts of src-tauri/src/url_policy.rs that stores and commands share.

/** Schemes a tab may be pointed at; `browser:` pages are mapped to bundled pages before loading. */
const ALLOWED_SCHEMES = new Set(["http:", "https:", "about:", "browser:"]);

/** Hosts the old build served its own pages from; a stored address on one of them is not web content. */
const OLD_APP_HOSTS = new Set(["tauri.localhost", "ipc.localhost"]);

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** True if `url` is something a tab may be pointed at. */
export function isNavigable(url: string): boolean {
  const u = parse(url);
  return u !== null && ALLOWED_SCHEMES.has(u.protocol);
}

/** True for a real web page: http(s), and not one of the browser's own pages. */
export function isWebContent(url: string): boolean {
  const u = parse(url);
  if (!u || (u.protocol !== "http:" && u.protocol !== "https:")) return false;
  return !OLD_APP_HOSTS.has(u.hostname.replace(/\.$/, "").toLowerCase());
}

/**
 * Whether `host` is covered by a list of hostnames the person wrote: the host itself, with or
 * without `www.`, and any subdomain, but only on a label boundary (`notexample.com` is another site).
 */
export function hostMatchesList(list: readonly string[], host: string): boolean {
  const h = normalizeHost(host);
  if (list.length === 0 || h === "") return false;
  return list.some((entry) => {
    const e = normalizeHost(entry);
    return e !== "" && (h === e || h.endsWith(`.${e}`));
  });
}
