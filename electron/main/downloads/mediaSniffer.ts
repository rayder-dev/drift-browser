const MAX_PER_TAB = 40;
const MIN_DIRECT_BYTES = 256 * 1024;

export type MediaKind = "direct" | "hls" | "dash";

export interface MediaCandidate {
  id: string;
  url: string;
  kind: MediaKind;
  contentType: string;
  size: number | null;
  referer: string | null;
  origin: string | null;
  pageUrl: string;
  detectedAt: number;
}

export interface Observed {
  url: string;
  status: number;
  contentType: string;
  size: number | null;
  referer: string | null;
  origin: string | null;
  pageUrl: string;
}

const SEGMENT_EXTENSIONS = new Set(["ts", "m4s", "m4f", "cmfv", "cmfa", "cmft", "aac", "vtt", "webvtt", "srt", "fmp4", "key"]);
const MEDIA_EXTENSIONS = new Set(["mp4", "m4v", "webm", "mkv", "mov", "flv", "avi", "wmv", "mpg", "mpeg", "3gp", "mp3", "m4a", "ogg", "oga", "ogv", "opus", "wav", "flac"]);

export function classify(url: string, status: number, contentType: string, size: number | null): MediaKind | null {
  if (status !== 200 && status !== 206) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const path = parsed.pathname.toLowerCase();
  const ct = contentType.split(";")[0].trim().toLowerCase();

  if (ct.includes("mpegurl") || path.endsWith(".m3u8")) return "hls";
  if (ct === "application/dash+xml" || path.endsWith(".mpd")) return "dash";

  const dot = path.lastIndexOf(".");
  const ext = dot < 0 ? "" : path.slice(dot + 1);
  if (SEGMENT_EXTENSIONS.has(ext) || ct === "video/mp2t" || ct === "video/iso.segment") return null;
  if (path.endsWith("/videoplayback") || parsed.searchParams.has("range") || parsed.searchParams.has("bytestart")) return null;

  const mediaType = ct.startsWith("video/") || ct.startsWith("audio/") || ct === "application/ogg";
  const octet = ct === "" || ct === "application/octet-stream" || ct === "binary/octet-stream";
  if (!(mediaType || (octet && MEDIA_EXTENSIONS.has(ext)))) return null;
  if (size !== null && size < MIN_DIRECT_BYTES) return null;
  if (size === null && ct.startsWith("audio/")) return null;
  return "direct";
}

const TOKEN_PARAM = /^(token|expires?|exp|sig|signature|hdnts|hdnea|policy|key-pair-id|x-amz-.*|auth|st|e|hash|md5|t|ts|time|timestamp|nonce|session|sid|cb|rand|_)$/i;

function identity(url: string): string {
  try {
    const u = new URL(url);
    const which = [...u.searchParams].filter(([key]) => !TOKEN_PARAM.test(key)).map(([key, value]) => `${key}=${value}`).sort();
    return `${u.protocol}//${u.hostname}${u.pathname}${which.length > 0 ? `?${which.join("&")}` : ""}`;
  } catch {
    return url;
  }
}

export class MediaSniffer {
  private readonly tabs = new Map<string, MediaCandidate[]>();
  private nextId = 0;

  observe(tabId: string, seen: Observed): MediaCandidate | null {
    const kind = classify(seen.url, seen.status, seen.contentType, seen.size);
    if (!kind) return null;
    const key = identity(seen.url);
    const list = this.tabs.get(tabId) ?? [];
    this.tabs.set(tabId, list);

    const existing = list.find((c) => c.kind === kind && identity(c.url) === key);
    if (existing) {
      existing.url = seen.url;
      if (seen.referer) existing.referer = seen.referer;
      if (seen.origin) existing.origin = seen.origin;
      if (existing.size === null) existing.size = seen.size;
      return null;
    }
    const candidate: MediaCandidate = {
      id: String(++this.nextId),
      url: seen.url,
      kind,
      contentType: seen.contentType,
      size: seen.size,
      referer: seen.referer,
      origin: seen.origin,
      pageUrl: seen.pageUrl,
      detectedAt: Date.now(),
    };
    list.push(candidate);
    if (list.length > MAX_PER_TAB) list.shift();
    return candidate;
  }

  list(tabId: string): MediaCandidate[] {
    return (this.tabs.get(tabId) ?? []).map((c) => ({ ...c }));
  }

  count(tabId: string): number {
    return this.tabs.get(tabId)?.length ?? 0;
  }

  get(tabId: string, id: string): MediaCandidate | undefined {
    const found = this.tabs.get(tabId)?.find((c) => c.id === id);
    return found && { ...found };
  }

  clear(tabId: string): boolean {
    const list = this.tabs.get(tabId);
    this.tabs.delete(tabId);
    return !!list && list.length > 0;
  }
}
