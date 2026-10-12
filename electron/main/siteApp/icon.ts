import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { getDomain } from "tldts";

// Port of the helpers in src-tauri/src/site_app.rs: a site's own icon for its desktop shortcut, and the
// small name/host rules around it. The shortcut wears the site's face rather than the browser's.

/** Generous for a favicon or apple-touch-icon (a few KB to a few hundred KB) while ruling out a multi-gigabyte response. */
const MAX_ICON_BYTES = 4 * 1024 * 1024;
const MAX_HTML_BYTES = 256 * 1024;
const FETCH_TIMEOUT_MS = 8000;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const hostOf = (url: URL) => url.hostname.toLowerCase();

/** A window title from the address when the caller has nothing better: the host without "www.". */
export function titleFor(url: URL): string {
  const host = hostOf(url);
  return host.startsWith("www.") ? host.slice(4) : host;
}

/**
 * Whether two addresses belong to one site: the same registrable domain (m.youtube.com, www.youtube.com
 * and consent.youtube.com are all youtube.com), or the same host where there is none (an IP, localhost).
 * Comparing whole hosts sent a site's own subdomains out of its app window.
 */
export function sameSite(a: URL, b: URL): boolean {
  const [ha, hb] = [hostOf(a), hostOf(b)];
  if (ha === hb) return true;
  const [da, db] = [getDomain(ha), getDomain(hb)];
  return da !== null && db !== null && da === db;
}

/** Everything Windows refuses in a file name, plus the length cap, and the device names (CON.lnk is still the console). */
export function safeFileName(title: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = Array.from(title).map((c) => (/[<>:"/\\|?*]/.test(c) || c.codePointAt(0)! < 0x20 ? "-" : c)).join("");
  const capped = Array.from(cleaned.trim().replace(/\.+$/, "")).slice(0, 64).join("");
  if (capped === "") return "Site";
  const stem = (capped.split(".")[0] ?? "").trimEnd().toLowerCase();
  const devices = ["con", "prn", "aux", "nul", ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`), ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`)];
  if (!devices.includes(stem)) return capped;
  const dot = capped.indexOf(".");
  return dot < 0 ? `${capped} (site)` : `${capped.slice(0, dot).trimEnd()} (site)${capped.slice(dot)}`;
}

/** One attribute's value out of a tag, quoted or not. */
export function attribute(tag: string, name: string): string | null {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i");
  const m = re.exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3] ?? null) : null;
}

/**
 * The icons a page declares in its own <head>, largest first. The document is read rather than paths
 * guessed: a site may serve its icons from any URL (a hashed asset path, a CDN) and says so in a <link>.
 */
export function declaredIcons(html: string, base: URL): URL[] {
  const found: [number, URL][] = [];
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    const rel = (attribute(tag, "rel") ?? "").toLowerCase();
    if (!rel.includes("icon")) continue;
    const href = attribute(tag, "href");
    if (!href) continue;
    let icon: URL;
    try {
      icon = new URL(href.trim(), base);
    } catch {
      continue;
    }
    const declared = Number.parseInt((attribute(tag, "sizes") ?? "").split(/x/i)[0].trim(), 10);
    found.push([Number.isFinite(declared) ? declared : rel.includes("apple-touch") ? 180 : 1, icon]);
  }
  found.sort((a, b) => b[0] - a[0]);
  const seen = new Set<string>();
  return found.filter(([, u]) => !seen.has(u.href) && seen.add(u.href)).map(([, u]) => u);
}

const startsWith = (bytes: Uint8Array, sig: number[]) => sig.every((b, i) => bytes[i] === b);

/** The width of an icon, PNG or ICO; for an ICO the largest image in the directory. Null when the bytes are neither. */
export function iconSize(bytes: Buffer): number | null {
  if (startsWith(bytes, PNG_MAGIC) && bytes.length >= 24) {
    const width = bytes.readUInt32BE(16);
    return width > 0 ? width : null;
  }
  if (bytes.length > 6 && startsWith(bytes, [0, 0, 1, 0])) {
    const count = bytes.readUInt16LE(4);
    let largest = 0;
    for (let i = 0; i < count; i++) {
      if (6 + i * 16 >= bytes.length) return null;
      const w = bytes[6 + i * 16];
      largest = Math.max(largest, w === 0 ? 256 : w);
    }
    return largest > 0 ? largest : null;
  }
  return null;
}

/**
 * `bytes` as the contents of an .ico file, or null when they are neither an ICO nor a PNG. A shortcut's
 * icon must be an .ico on disk (the shell reads it itself, long after this browser has exited), but an
 * ICO may contain a PNG, so the bytes are wrapped in the 22-byte directory the format needs.
 */
export function icoBytes(bytes: Buffer): Buffer | null {
  if (bytes.length > 6 && startsWith(bytes, [0, 0, 1, 0])) return bytes;
  if (!startsWith(bytes, PNG_MAGIC) || bytes.length < 24) return null;
  const [w, h] = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  if (w > 256 || h > 256 || w === 0 || h === 0) return null;
  const head = Buffer.alloc(22);
  head.set([0, 0, 1, 0, 1, 0], 0);
  head[6] = w === 256 ? 0 : w;
  head[7] = h === 256 ? 0 : h;
  head.writeUInt16LE(1, 10);
  head.writeUInt16LE(32, 12);
  head.writeUInt32LE(bytes.length, 14);
  head.writeUInt32LE(22, 18);
  return Buffer.concat([head, bytes]);
}

/** A response body up to `max` bytes; the download is aborted rather than buffered whole when it would be exceeded. */
async function cappedBytes(response: Response, max: number): Promise<Buffer | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!response.body) return null;
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.length;
    if (total > max) return null;
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function get(url: URL, max: number, userAgent: string): Promise<Buffer | null> {
  try {
    const response = await fetch(url, { headers: { "User-Agent": userAgent }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    return response.ok ? await cappedBytes(response, max) : null;
  } catch {
    return null;
  }
}

const CANDIDATES = ["/apple-touch-icon.png", "/apple-touch-icon-precomposed.png", "/android-chrome-192x192.png", "/icon-192x192.png", "/favicon-196x196.png", "/favicon-192x192.png", "/favicon.png", "/favicon.ico"];

/**
 * Fetches the site's own icon and writes it as an .ico under `dir`. Not simply /favicon.ico: that is
 * usually 16 or 32 pixels, and Windows draws a shortcut at 48 and its large view at 256. Declared icons
 * are tried first, largest first, then the conventional names; whatever comes back is measured rather than
 * trusted by its name. Best effort throughout: null means the shortcut keeps the browser's own icon.
 */
export async function fetchSiteIcon(url: URL, dir: string, label: string, userAgent: string): Promise<string | null> {
  let best: { size: number; bytes: Buffer } | null = null;
  const consider = (bytes: Buffer): number => {
    const size = iconSize(bytes);
    if (size === null) return 0;
    if (!best || size > best.size) best = { size, bytes };
    return size;
  };
  const page = await get(url, MAX_HTML_BYTES, userAgent);
  if (page) {
    for (const icon of declaredIcons(page.toString("utf8"), url)) {
      const bytes = await get(icon, MAX_ICON_BYTES, userAgent);
      if (bytes && consider(bytes) >= 128) break;
    }
  }
  if (!best || (best as { size: number }).size < 128) {
    for (const candidate of CANDIDATES) {
      const bytes = await get(new URL(candidate, url), MAX_ICON_BYTES, userAgent);
      if (bytes && consider(bytes) >= 128) break;
    }
  }
  const chosen = best as { size: number; bytes: Buffer } | null;
  const file = chosen && icoBytes(chosen.bytes);
  if (!file) return null;
  const target = path.join(dir, `${label}-${createHash("sha256").update(file).digest("hex").slice(0, 16)}.ico`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    // An older icon for the same site is replaced, not left behind.
    for (const name of fs.readdirSync(dir)) if (name.startsWith(`${label}-`) && path.join(dir, name) !== target) fs.rmSync(path.join(dir, name), { force: true });
    fs.writeFileSync(target, file);
  } catch {
    return null;
  }
  return target;
}
