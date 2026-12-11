const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const codePoint = (n: number) => (Number.isInteger(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : "");
const NAMED: Record<string, string> = { nbsp: " ", lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
const unescapeHtml = (s: string) =>
  s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(nbsp|lt|gt|quot|apos|amp));/gi, (whole, hex?: string, dec?: string, name?: string) => {
    if (hex !== undefined) return codePoint(parseInt(hex, 16));
    if (dec !== undefined) return codePoint(Number(dec));
    return NAMED[(name ?? "").toLowerCase()] ?? whole;
  });

function sensibleSeconds(n: number): number | null {
  let seconds = n;
  for (let i = 0; i < 2 && seconds > 4_102_444_800; i++) seconds = Math.floor(seconds / 1000);
  return seconds > 0 && seconds <= 4_102_444_800 ? seconds : null;
}

const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));

export interface NetscapeEntry {
  url: string;
  title: string;
  addDate: number | null;
}

export function exportNetscape(title: string, entries: Iterable<readonly [url: string, title: string, timestampMs: number]>): string {
  const t = escapeHtml(title);
  let out = `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n<TITLE>${t}</TITLE>\n<H1>${t}</H1>\n<DL><p>\n`;
  for (const [url, entryTitle, timestampMs] of entries) {
    out += `    <DT><A HREF="${escapeHtml(url)}" ADD_DATE="${Math.trunc(timestampMs / 1000)}">${escapeHtml(entryTitle)}</A>\n`;
  }
  return `${out}</DL><p>\n`;
}

function tagEnd(tag: string): number {
  let quote: string | null = null;
  for (let i = 0; i < tag.length; i++) {
    const ch = tag[i];
    if (quote === null && (ch === '"' || ch === "'")) quote = ch;
    else if (quote !== null && ch === quote) quote = null;
    else if (quote === null && ch === ">") return i;
  }
  return -1;
}

const OPENING = /<a\s/;

function anchorLines(html: string): string[] {
  const lines = html.split(/\r?\n/);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    if (OPENING.test(asciiLower(line)) && !asciiLower(line).includes("</a>")) {
      let joined = line;
      for (let j = i + 1; j < lines.length && j <= i + 5; j++) {
        const next = asciiLower(lines[j]);
        if (/<(a|dt|dd|dl|h3)[\s>]/.test(next)) break;
        joined += ` ${lines[j].trim()}`;
        if (next.includes("</a>")) {
          line = joined;
          i = j;
          break;
        }
      }
    }
    out.push(line);
  }
  return out;
}

const MAX_ENTRIES = 200_000;

function parseAnchor(rest: string): { entry: NetscapeEntry; reach: number } | null {
  const end = tagEnd(rest);
  if (end < 0) return null;
  const tag = rest.slice(0, end);

  const attribute = (name: string): string | null => {
    const m = new RegExp(`(?:^|[\\s<])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>"']+))`, "i").exec(tag);
    return m ? (m[1] ?? m[2] ?? m[3] ?? null) : null;
  };
  const url = attribute("href");
  if (url === null || url === "") return null;

  let addDate: number | null = null;
  const dateText = attribute("add_date");
  if (dateText !== null && /^-?\d+$/.test(dateText)) addDate = sensibleSeconds(Number(dateText));

  const afterTag = rest.slice(end + 1);
  const close = asciiLower(afterTag).indexOf("</a>");
  const titleRaw = close >= 0 ? afterTag.slice(0, close) : afterTag;
  const title = unescapeHtml(titleRaw.trim());
  const fixedUrl = unescapeHtml(url);
  return { entry: { url: fixedUrl, title: title === "" ? fixedUrl : title, addDate }, reach: end + 1 + (close >= 0 ? close + 4 : afterTag.length) };
}

export function parseNetscape(html: string): NetscapeEntry[] {
  const result: NetscapeEntry[] = [];
  const opening = new RegExp(OPENING.source, "g");
  for (const line of anchorLines(html)) {
    const lower = asciiLower(line);
    opening.lastIndex = 0;
    let found: RegExpExecArray | null;
    while ((found = opening.exec(lower)) !== null) {
      if (result.length >= MAX_ENTRIES) return result;
      const parsed = parseAnchor(line.slice(found.index));
      if (!parsed) continue;
      result.push(parsed.entry);
      opening.lastIndex = found.index + parsed.reach;
    }
  }
  return result;
}
