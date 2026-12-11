export interface Variant {
  url: string;
  bandwidth: number;
  width: number | null;
  height: number | null;
  audioGroup: string | null;
}

export const variantLabel = (v: Variant): string => (v.height !== null ? `${v.height}p` : `${Math.floor(v.bandwidth / 1000)} kbps`);

export interface Rendition {
  group: string;
  kind: string;
  uri: string | null;
  default: boolean;
}

export interface Key {
  method: string;
  uri: string | null;
  iv: Buffer | null;
  keyFormat: string | null;
}

export interface Segment {
  url: string;
  duration: number;
  sequence: number;
  key: Key | null;
  range: [number, number] | null;
}

export interface InitSection {
  url: string;
  range: [number, number] | null;
}

export type Playlist =
  | { kind: "master"; variants: Variant[]; renditions: Rendition[] }
  | { kind: "media"; segments: Segment[]; init: InitSection | null; ended: boolean };

function attributes(list: string): Map<string, string> {
  const out = new Map<string, string>();
  let rest = list.trim();
  while (rest !== "") {
    const eq = rest.indexOf("=");
    if (eq < 0) break;
    const key = rest.slice(0, eq).trim().toUpperCase();
    rest = rest.slice(eq + 1);
    let value: string;
    if (rest.startsWith('"')) {
      const end = rest.indexOf('"', 1);
      const close = end < 0 ? rest.length : end;
      value = rest.slice(1, close);
      rest = rest.slice(close + 1);
    } else {
      const end = rest.indexOf(",");
      const close = end < 0 ? rest.length : end;
      value = rest.slice(0, close).trim();
      rest = rest.slice(close);
    }
    rest = rest.replace(/^,+/, "").trimStart();
    if (!out.has(key)) out.set(key, value);
  }
  return out;
}

function parseIv(text: string): Buffer | null {
  const hex = text.trim().replace(/^0x/i, "");
  if (hex === "" || hex.length > 32 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  return Buffer.from(hex.padStart(32, "0"), "hex");
}

function parseRange(text: string, previousEnd: number): [number, number] | null {
  const [lenText, offsetText] = text.split("@");
  const len = Number(lenText.trim());
  const offset = offsetText === undefined ? previousEnd : Number(offsetText.trim());
  if (!Number.isSafeInteger(len) || !Number.isSafeInteger(offset) || len <= 0 || offset < 0 || !/^\s*\d+\s*$/.test(lenText)) return null;
  return [len, offset];
}

function resolve(base: string, reference: string): string | null {
  try {
    return new URL(reference.trim(), base).toString();
  } catch {
    return null;
  }
}

export function parseHls(text: string, base: string): Playlist {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "");
  if (lines[0] !== "#EXTM3U") throw new Error("not an HLS playlist");

  const variants: Variant[] = [];
  const renditions: Rendition[] = [];
  let pendingVariant: Map<string, string> | null = null;
  const segments: Segment[] = [];
  let init: InitSection | null = null;
  let ended = false;
  let mediaSequence = 0;
  let key: Key | null = null;
  let nextDuration = 0;
  let nextRange: [number, number] | null = null;
  let lastRangeEnd = 0;

  for (const line of lines) {
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      pendingVariant = attributes(line.slice("#EXT-X-STREAM-INF:".length));
    } else if (line.startsWith("#EXT-X-MEDIA:")) {
      const a = attributes(line.slice("#EXT-X-MEDIA:".length));
      const uri = a.get("URI");
      renditions.push({ group: a.get("GROUP-ID") ?? "", kind: a.get("TYPE") ?? "", uri: uri ? resolve(base, uri) : null, default: a.get("DEFAULT") === "YES" });
    } else if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
      mediaSequence = Number.parseInt(line.slice("#EXT-X-MEDIA-SEQUENCE:".length).trim(), 10) || 0;
    } else if (line === "#EXT-X-ENDLIST") {
      ended = true;
    } else if (line.startsWith("#EXT-X-KEY:")) {
      const a = attributes(line.slice("#EXT-X-KEY:".length));
      const method = a.get("METHOD") ?? "NONE";
      const uri = a.get("URI");
      const iv = a.get("IV");
      key = method === "NONE" ? null : { method, uri: uri ? resolve(base, uri) : null, iv: iv ? parseIv(iv) : null, keyFormat: a.get("KEYFORMAT") ?? null };
    } else if (line.startsWith("#EXT-X-MAP:")) {
      const a = attributes(line.slice("#EXT-X-MAP:".length));
      const uri = a.get("URI");
      const url = uri ? resolve(base, uri) : null;
      if (url) {
        const range = a.get("BYTERANGE");
        init = { url, range: range ? parseRange(range, 0) : null };
      }
    } else if (line.startsWith("#EXTINF:")) {
      nextDuration = Number.parseFloat(line.slice("#EXTINF:".length).split(",")[0].trim()) || 0;
    } else if (line.startsWith("#EXT-X-BYTERANGE:")) {
      nextRange = parseRange(line.slice("#EXT-X-BYTERANGE:".length), lastRangeEnd);
    } else if (line.startsWith("#")) {
      continue;
    } else if (pendingVariant) {
      const attrs = pendingVariant;
      pendingVariant = null;
      const [w, h] = (attrs.get("RESOLUTION") ?? "").split("x");
      const url = resolve(base, line);
      if (url) {
        variants.push({
          url,
          bandwidth: Number.parseInt(attrs.get("BANDWIDTH") ?? "", 10) || 0,
          width: /^\d+$/.test(w ?? "") ? Number(w) : null,
          height: /^\d+$/.test(h ?? "") ? Number(h) : null,
          audioGroup: attrs.get("AUDIO") ?? null,
        });
      }
    } else {
      const url = resolve(base, line);
      if (!url) continue;
      if (nextRange) lastRangeEnd = nextRange[1] + nextRange[0];
      segments.push({ url, duration: nextDuration, sequence: mediaSequence + segments.length, key, range: nextRange });
      nextDuration = 0;
      nextRange = null;
    }
  }

  if (variants.length > 0) return { kind: "master", variants, renditions };
  return { kind: "media", segments, init, ended };
}

export function pickVariant(variants: Variant[], wantedUrl: string | null | undefined): Variant | null {
  const wanted = wantedUrl ? variants.find((v) => v.url === wantedUrl) : undefined;
  if (wanted) return wanted;
  let best: Variant | null = null;
  for (const v of variants) {
    if (!best || (v.height ?? 0) > (best.height ?? 0) || ((v.height ?? 0) === (best.height ?? 0) && v.bandwidth > best.bandwidth)) best = v;
  }
  return best;
}

export function audioRendition(variant: Variant, renditions: Rendition[]): Rendition | null {
  if (!variant.audioGroup) return null;
  const inGroup = renditions.filter((r) => r.kind === "AUDIO" && r.group === variant.audioGroup && r.uri !== null);
  return inGroup.find((r) => r.default) ?? inGroup[0] ?? null;
}

export type Protection = { kind: "drm"; system: string } | { kind: "sampleAes" };

const DRM_KEY_FORMATS = [
  "com.apple.streamingkeydelivery",
  "com.microsoft.playready",
  "edef8ba9-79d6-4ace-a3c8-27dcd51d21ed",
  "com.widevine",
  "9a04f079-9840-4286-ab92-e65be0885f95",
];

export function hlsProtection(text: string): Protection | null {
  let sampleAes = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const rest = line.startsWith("#EXT-X-KEY:") ? line.slice(11) : line.startsWith("#EXT-X-SESSION-KEY:") ? line.slice(19) : null;
    if (rest === null) continue;
    const a = attributes(rest);
    const method = a.get("METHOD") ?? "NONE";
    if (method === "NONE") continue;
    const format = a.get("KEYFORMAT");
    if (format && DRM_KEY_FORMATS.some((d) => format.toLowerCase().includes(d))) return { kind: "drm", system: format };
    if (method === "SAMPLE-AES" || method === "SAMPLE-AES-CTR" || method === "SAMPLE-AES-CENC") sampleAes = true;
  }
  return sampleAes ? { kind: "sampleAes" } : null;
}

export function mpdProtection(text: string): string | null {
  const at = text.indexOf("<ContentProtection");
  if (at < 0) return null;
  const close = text.indexOf(">", at);
  const tag = text.slice(at, close < 0 ? text.length : close);
  return /schemeIdUri="([^"]*)"/.exec(tag)?.[1] ?? "ContentProtection";
}
