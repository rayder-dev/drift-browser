import { buildSearchUrl } from "./searchEngine";
import { CustomEngine } from "./tauriApi";

// Single home for "is this a place or a search query?".
//
// This logic used to exist twice — once in hooks/useNavigation.ts for the
// chrome address bar, once in newtab/resolveInput.ts for the New Tab page,
// which runs standalone inside its own tab webview and can't reach the hook.
// Only the *hook* is unreachable from there, though; a plain module is not,
// and the two copies had already drifted apart. One module, two callers.

const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;

/** Schemes an address may actually be navigated to — the frontend mirror of
 * `url_policy::ALLOWED_SCHEMES` (src-tauri/src/url_policy.rs). Anything else
 * (`javascript:`, `file:`, `data:`, and the `browser://` sentinels, which
 * are chrome-side labels rather than real URLs) is treated as a search
 * query: the New Tab page navigates by assigning `window.location.href`, so
 * an unnavigable scheme there just lands the tab on an error page. */
const NAVIGABLE_SCHEMES = ["http://", "https://"];

/** A bare IPv4 address, optionally with a port and path — `192.168.1.10`,
 * `10.0.0.1:8080/status`. Recognised explicitly because the "last label
 * can't be all digits" rule below would otherwise send every LAN address to
 * a search engine.
 *
 * Each octet is range-checked rather than matched as "one to three digits".
 * The loose form accepted `999.999.999.999` — and, more to the point,
 * anything shaped like a version number or a dotted figure someone might
 * type to look up, e.g. `1.2.3.4` is a real address but `10.15.7.100`
 * versus `300.1.1.1` should not both navigate. An out-of-range quad now
 * falls through to the general host test below, whose all-digits rule sends
 * it to the search engine, which is what was meant by typing it. */
const OCTET = "(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4_RE = new RegExp(`^${OCTET}(\\.${OCTET}){3}(:\\d+)?([/?#].*)?$`);

function hasNavigableScheme(input: string): boolean {
  const lower = input.toLowerCase();
  return NAVIGABLE_SCHEMES.some((scheme) => lower.startsWith(scheme));
}

/** The last dot-separated label of the host part — `com` for
 * `example.com/x?y`, `5` for `1.5`. */
function lastHostLabel(input: string): string {
  const host = input.split(/[/?#]/, 1)[0];
  const labels = host.split(".");
  return labels[labels.length - 1] ?? "";
}

/** Ctrl+Enter in the address bar: a bare word becomes `www.<word>.com`,
 * as in every browser. Anything that already has a dot, a path, a port or
 * a space is left as it is. */
export function withDotCom(input: string): string {
  const trimmed = input.trim();
  return /^[\p{L}\p{N}-]+$/u.test(trimmed) ? `www.${trimmed}.com` : input;
}

export function isProbablyUrl(input: string): boolean {
  const trimmed = input.trim();
  if (/\s/.test(trimmed)) return false;
  if (SCHEME_RE.test(trimmed)) return hasNavigableScheme(trimmed);
  // Without a scheme, `name@host` is an email address, not a login for a
  // site: it went to `https://name@host`.
  if (trimmed.split(/[/?#]/, 1)[0].includes("@")) return false;
  if (/^localhost(:\d+)?([/?#].*)?$/i.test(trimmed)) return true;
  if (IPV4_RE.test(trimmed)) return true;
  if (!/^[^\s/]+\.[^\s/]{2,}(\/.*)?$/.test(trimmed)) return false;
  // A trailing label of pure digits is arithmetic or a version number, not a
  // hostname: typing `1.5` or `3.14` used to navigate to `https://1.5`
  // instead of searching for it. No real TLD is all-digits, and bare IPv4 —
  // the one case that legitimately ends in digits — was accepted above.
  return !/^\d+$/.test(lastHostLabel(trimmed));
}

/** Suffixes that only ever name a machine on the local network. */
const LOCAL_SUFFIXES = [".local", ".lan", ".home.arpa", ".internal", ".localhost"];

/** True for an address that names this machine or one on the local network —
 * a bare IPv4 address, `localhost`, or a local-only suffix. These almost
 * never serve HTTPS with a certificate anyone trusts (routers, printers,
 * NAS boxes, dev servers), so guessing `https://` for them only buys a
 * refused connection, a certificate error, or — for a device that silently
 * drops port 443 — a twenty-second timeout. Chrome's HTTPS upgrades skip
 * them for the same reason. */
function isLocalAddress(input: string): boolean {
  if (IPV4_RE.test(input)) return true;
  const host = input.split(/[/?#]/, 1)[0].replace(/:\d+$/, "").toLowerCase();
  return host === "localhost" || LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

export interface ResolvedInput {
  url: string;
  /** The `https://` was guessed for a scheme-less address rather than typed,
   * so if the site turns out not to speak HTTPS the tab may retry the same
   * address over plain `http://` (see `navigate_to`'s `httpFallback`). */
  httpFallback: boolean;
}

/** Resolves what the user typed into either a URL to navigate to or a search
 * URL for `searchEngine` (`"custom"` pairs with `customSearchUrl`). */
export function resolveInput(
  input: string,
  searchEngine: string,
  customSearchUrl: string,
  customEngines?: CustomEngine[],
): ResolvedInput {
  const trimmed = input.trim();
  if (isProbablyUrl(trimmed)) {
    if (hasNavigableScheme(trimmed)) return { url: trimmed, httpFallback: false };
    if (isLocalAddress(trimmed)) return { url: `http://${trimmed}`, httpFallback: false };
    return { url: `https://${trimmed}`, httpFallback: true };
  }
  return {
    url: searchUrlFor(trimmed, searchEngine, customSearchUrl, customEngines),
    httpFallback: false,
  };
}

/** `resolveInput` for callers that have no way to act on a fallback. */
export function resolveInputToUrl(
  input: string,
  searchEngine: string,
  customSearchUrl: string,
  customEngines?: CustomEngine[],
): string {
  return resolveInput(input, searchEngine, customSearchUrl, customEngines).url;
}

function searchUrlFor(
  trimmed: string,
  searchEngine: string,
  customSearchUrl: string,
  customEngines?: CustomEngine[],
): string {
  // A keyword-prefixed line (`w rust`) goes to that engine with the rest of
  // the line as the query. Checked after `isProbablyUrl` so a keyword that
  // happens to look like a host can't hijack an address, and only when
  // there *is* a rest — a bare keyword is a search for that word, not an
  // empty search on another engine.
  const engine = matchKeyword(trimmed, customEngines);
  if (engine) {
    return buildSearchUrl(engine.query, engine.keyword, customSearchUrl, customEngines);
  }
  return buildSearchUrl(trimmed, searchEngine, customSearchUrl, customEngines);
}

/** Splits `w rust` into the engine keyword and the query behind it. */
function matchKeyword(
  input: string,
  customEngines?: CustomEngine[],
): { keyword: string; query: string } | null {
  if (!customEngines || customEngines.length === 0) return null;
  const at = input.indexOf(" ");
  if (at <= 0) return null;
  const keyword = input.slice(0, at).toLowerCase();
  const query = input.slice(at + 1).trim();
  if (!query) return null;
  return customEngines.some((e) => e.keyword === keyword) ? { keyword, query } : null;
}
