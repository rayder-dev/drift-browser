import { getDomain } from "tldts";

// Pure rules for the privacy features, ported from src-tauri/src/privacy.rs, user_agent.rs and
// url_policy.rs. Kept apart from the engine so each can be tested on its own.

// ---- tracking parameters --------------------------------------------------------------------

const TRACKING_PARAMS = new Set([
  "fbclid", "gclid", "gclsrc", "dclid", "gbraid", "wbraid", "msclkid", "yclid", "ysclid", "twclid",
  "ttclid", "li_fat_id", "igshid", "igsh", "mc_eid", "mc_cid", "_hsenc", "_hsmi", "mkt_tok",
  "vero_id", "oly_enc_id", "oly_anon_id", "wickedid", "rb_clickid", "s_cid",
]);

const isTrackingParam = (key: string) => {
  const k = key.toLowerCase();
  return k.startsWith("utm_") || TRACKING_PARAMS.has(k);
};

/**
 * `url` without its tracking parameters, or null when it has none (or is not an ordinary web
 * address). The rest of the query keeps its order and exact spelling: it is cut apart on `&` and
 * put back, never re-encoded.
 */
export function stripTrackingParams(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const query = parsed.search.startsWith("?") ? parsed.search.slice(1) : "";
  if (query === "") return null;
  const kept: string[] = [];
  let removed = false;
  for (const piece of query.split("&")) {
    const key = piece.split("=")[0];
    if (piece !== "" && isTrackingParam(key)) removed = true;
    else kept.push(piece);
  }
  if (!removed) return null;
  const rest = kept.filter((p) => p !== "");
  parsed.search = rest.length === 0 ? "" : `?${rest.join("&")}`;
  return parsed.toString();
}

// ---- sites ----------------------------------------------------------------------------------

/** Hosts that serve "are you human" challenges: their requests are left whole or the challenge comes back blank. */
const HUMAN_CHECK_HOSTS = [
  "awswaf.com", "hcaptcha.com", "recaptcha.net", "challenges.cloudflare.com", "arkoselabs.com", "funcaptcha.com",
  "geetest.com", "captcha-delivery.com", "perimeterx.net", "px-cloud.net", "px-cdn.net",
];

export function isHumanCheckHost(host: string): boolean {
  const h = host.toLowerCase();
  return HUMAN_CHECK_HOSTS.some((e) => h === e || h.endsWith(`.${e}`));
}

/** Two hosts of one registrable domain (`www.imdb.com`, `images.imdb.com`) are one site. */
export function sameSiteHosts(a: string, b: string): boolean {
  if (a === b) return true;
  const da = getDomain(a);
  const db = getDomain(b);
  return da !== null && db !== null && da === db;
}

/** The scheme, host and port of an address, or null. */
export function originOfUrl(url: string): string | null {
  try {
    const u = new URL(url);
    return u.host ? `${u.protocol}//${u.host}` : null;
  } catch {
    return null;
  }
}

// ---- user agent and client hints --------------------------------------------------------------

/** `Drift/<version>` appended to the user agent, in the place of the engine's own app tokens. */
export function debrandUserAgent(ua: string, version: string, appName?: string): string {
  const parts = ua
    .split(/\s+/)
    .filter((p) => p !== "")
    .filter((p) => !p.startsWith("Edg/") && !p.startsWith("Edge/") && !p.startsWith("Drift/") && !p.startsWith("Electron/") && !(appName && p.startsWith(`${appName}/`)));
  parts.push(`Drift/${version}`);
  return parts.join(" ");
}

/** A `Sec-CH-UA` list with Edge taken out and Drift put in. */
export function debrandClientHint(value: string, majorVersion: string): string {
  const entries = value
    .split(",")
    .map((e) => e.trim())
    .filter((e) => e !== "")
    .filter((e) => !/microsoft edge/i.test(e) && !e.toLowerCase().includes('"drift"'));
  entries.push(`"Drift";v="${majorVersion}"`);
  return entries.join(", ");
}

/** The user agent a site asked to be given instead (`example.com` also covers `www.example.com` and subdomains). */
export function siteUserAgent(rules: Record<string, string>, url: string): string | null {
  const entries = Object.entries(rules);
  if (entries.length === 0) return null;
  let host: string;
  try {
    host = new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
  for (const [ruleHost, ua] of entries) {
    const r = ruleHost.replace(/^www\./, "").toLowerCase();
    if (r !== "" && (host === r || host.endsWith(`.${r}`))) return ua;
  }
  return null;
}
