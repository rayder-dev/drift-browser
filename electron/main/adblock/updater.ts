import fs from "node:fs";
import path from "node:path";

export interface ListSource {
  file: string;
  url: string;
  title: string;
  optional?: boolean;
}

export const LIST_SOURCES: ListSource[] = [
  { file: "easylist.txt", url: "https://easylist.to/easylist/easylist.txt", title: "EasyList" },
  { file: "easyprivacy.txt", url: "https://easylist.to/easylist/easyprivacy.txt", title: "EasyPrivacy" },
  { file: "ru-adlist.txt", url: "https://easylist-downloads.adblockplus.org/advblock.txt", title: "RU, UA, UZ, KZ", optional: true },
  { file: "adguard-russian.txt", url: "https://filters.adtidy.org/extension/ublock/filters/1.txt", title: "AdGuard Russian filter", optional: true },
];

export const MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const CHECK_EVERY_MS = 3 * 60 * 60 * 1000;
const MIN_BYTES = 200_000;
const MAX_BYTES = 40_000_000;

export function looksLikeList(text: string, title: string): boolean {
  if (text.length < MIN_BYTES || text.length > MAX_BYTES) return false;
  const head = text.slice(0, 2000);
  return /^!?\[Adblock Plus/i.test(head) && new RegExp(`^! Title: ${title}\\s*$`, "m").test(head);
}

const stampFile = (dir: string) => path.join(dir, "updated.json");

export function lastUpdate(dir: string): number {
  try {
    const t = (JSON.parse(fs.readFileSync(stampFile(dir), "utf8")) as { at?: unknown }).at;
    return typeof t === "number" && Number.isFinite(t) ? t : 0;
  } catch {
    return 0;
  }
}

export function isDue(dir: string, now: number): boolean {
  const last = lastUpdate(dir);
  return last === 0 || now - last >= MAX_AGE_MS;
}

export function readFetchedLists(dir: string, sources: ListSource[] = LIST_SOURCES): string | null {
  const parts: string[] = [];
  for (const s of sources) {
    try {
      const text = fs.readFileSync(path.join(dir, s.file), "utf8");
      if (!looksLikeList(text, s.title)) {
        if (s.optional) continue;
        return null;
      }
      parts.push(text);
    } catch {
      if (s.optional) continue;
      return null;
    }
  }
  return parts.join("\n");
}

export async function fetchLists(
  dir: string,
  fetchText: (url: string) => Promise<string>,
  now: number,
  sources: ListSource[] = LIST_SOURCES,
): Promise<boolean> {
  const fetched: { source: ListSource; text: string }[] = [];
  for (const source of sources) {
    try {
      const text = await fetchText(source.url);
      if (!looksLikeList(text, source.title)) throw new Error(`${source.url} did not answer with ${source.title}`);
      fetched.push({ source, text });
    } catch (e) {
      if (!source.optional) throw e;
      console.warn(`optional list ${source.file} not fetched:`, e instanceof Error ? e.message : e);
    }
  }
  fs.mkdirSync(dir, { recursive: true });
  let changed = false;
  for (const { source, text } of fetched) {
    const file = path.join(dir, source.file);
    let before = "";
    try {
      before = fs.readFileSync(file, "utf8");
    } catch {
      void 0;
    }
    if (before === text) continue;
    changed = true;
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  }
  fs.writeFileSync(stampFile(dir), JSON.stringify({ at: now }));
  return changed;
}
