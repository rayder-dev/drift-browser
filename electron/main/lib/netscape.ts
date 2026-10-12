// Port of src-tauri/src/bookmarks/netscape.rs: the "Netscape bookmark file" every browser exports and
// imports (HTML, one <A HREF> per line). Used for bookmarks and, with visit times, for history.

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const unescapeHtml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

/** Lower-cases ASCII only, so positions in the lowered copy are positions in the original. */
const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));

export interface NetscapeEntry {
  url: string;
  title: string;
  /** Seconds since the epoch, when the file says. */
  addDate: number | null;
}

/** The file for `(url, title, time in ms)` entries. */
export function exportNetscape(title: string, entries: Iterable<readonly [url: string, title: string, timestampMs: number]>): string {
  const t = escapeHtml(title);
  let out = `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n<TITLE>${t}</TITLE>\n<H1>${t}</H1>\n<DL><p>\n`;
  for (const [url, entryTitle, timestampMs] of entries) {
    out += `    <DT><A HREF="${escapeHtml(url)}" ADD_DATE="${Math.trunc(timestampMs / 1000)}">${escapeHtml(entryTitle)}</A>\n`;
  }
  return `${out}</DL><p>\n`;
}

/** Where the opening tag ends: the first `>` outside quotes. */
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

/** One entry per line that holds an anchor with an address; the format has one anchor a line. */
export function parseNetscape(html: string): NetscapeEntry[] {
  const result: NetscapeEntry[] = [];
  for (const line of html.split(/\r?\n/)) {
    const lower = asciiLower(line);
    const anchor = lower.indexOf("<a ");
    if (anchor < 0) continue;
    const rest = line.slice(anchor);
    const end = tagEnd(rest);
    if (end < 0) continue;
    const tag = rest.slice(0, end);
    const tagLower = lower.slice(anchor, anchor + end);

    const hrefAt = tagLower.indexOf('href="');
    if (hrefAt < 0) continue;
    const afterHref = tag.slice(hrefAt + 6);
    const hrefEnd = afterHref.indexOf('"');
    if (hrefEnd < 0) continue;
    const url = afterHref.slice(0, hrefEnd);
    if (url === "") continue;

    let addDate: number | null = null;
    const dateAt = tagLower.indexOf('add_date="');
    if (dateAt >= 0) {
      const after = tag.slice(dateAt + 10);
      const close = after.indexOf('"');
      if (close >= 0 && /^-?\d+$/.test(after.slice(0, close))) addDate = Number(after.slice(0, close));
    }

    const afterTag = rest.slice(end + 1);
    const close = asciiLower(afterTag).indexOf("</a>");
    const titleRaw = close >= 0 ? afterTag.slice(0, close) : afterTag;
    const title = unescapeHtml(titleRaw.trim());
    const fixedUrl = unescapeHtml(url);
    result.push({ url: fixedUrl, title: title === "" ? fixedUrl : title, addDate });
  }
  return result;
}
