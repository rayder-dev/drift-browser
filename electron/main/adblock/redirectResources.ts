import fs from "node:fs";
import path from "node:path";

const RAW = "https://raw.githubusercontent.com/gorhill/uBlock/master/src";
const LISTING = "https://api.github.com/repos/gorhill/uBlock/contents/src/web_accessible_resources";
export const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_FILE_BYTES = 3_000_000;
const MAX_FILES = 300;
const MIN_RESOURCES = 30;

export interface Resource {
  name: string;
  aliases?: string[];
  kind: unknown;
  content: string;
}

const isResource = (r: unknown): r is Resource => {
  const o = r as Resource | null;
  return !!o && typeof o === "object" && typeof o.name === "string" && o.name !== "" && typeof o.content === "string" && typeof o.kind === "object" && o.kind !== null;
};

export function mergeResources(bundled: unknown[], fetched: unknown[]): unknown[] {
  const fresh = new Map(fetched.filter(isResource).map((r) => [r.name, r]));
  const used = new Set<string>();
  const merged = bundled.map((r) => {
    const name = (r as Resource | null)?.name;
    const replacement = typeof name === "string" ? fresh.get(name) : undefined;
    if (replacement && name) used.add(name);
    return replacement ?? r;
  });
  for (const [name, r] of fresh) if (!used.has(name)) merged.push(r);
  return merged;
}

const file = (dir: string) => path.join(dir, "redirect-resources.json");
const stamp = (dir: string) => path.join(dir, "redirect-resources.stamp");

export function readFetchedResources(dir: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file(dir), "utf8"));
    return Array.isArray(parsed) && parsed.length >= MIN_RESOURCES && parsed.every(isResource) ? parsed : [];
  } catch {
    return [];
  }
}

export function resourcesDue(dir: string, now: number): boolean {
  try {
    const at = Number(fs.readFileSync(stamp(dir), "utf8"));
    return !Number.isFinite(at) || at <= 0 || now - at >= MAX_AGE_MS;
  } catch {
    return true;
  }
}

export async function fetchRedirectResources(
  dir: string,
  fetchBytes: (url: string) => Promise<Buffer>,
  assemble: (webAccessibleDir: string, redirectResourcesFile: string) => unknown[],
  now: number,
): Promise<boolean> {
  const work = path.join(dir, "redirect-work");
  fs.rmSync(work, { recursive: true, force: true });
  const war = path.join(work, "web_accessible_resources");
  fs.mkdirSync(war, { recursive: true });
  try {
    const listing: unknown = JSON.parse((await fetchBytes(LISTING)).toString("utf8"));
    if (!Array.isArray(listing)) throw new Error("the listing of uBlock Origin's resources was not a list");
    let files = 0;
    for (const entry of listing as { name?: unknown; type?: unknown }[]) {
      if (entry?.type !== "file" || typeof entry.name !== "string" || !/^[\w][\w.-]*$/.test(entry.name)) continue;
      if (++files > MAX_FILES) break;
      const bytes = await fetchBytes(`${RAW}/web_accessible_resources/${entry.name}`);
      if (bytes.length > MAX_FILE_BYTES) continue;
      fs.writeFileSync(path.join(war, entry.name), bytes);
    }
    const redirects = path.join(work, "redirect-resources.js");
    fs.writeFileSync(redirects, await fetchBytes(`${RAW}/js/redirect-resources.js`));

    const assembled = assemble(war, redirects);
    if (!Array.isArray(assembled) || assembled.length < MIN_RESOURCES || !assembled.every(isResource)) {
      throw new Error(`the resources came out as ${Array.isArray(assembled) ? assembled.length : "nothing"}; the layout of the repository may have changed`);
    }
    const text = JSON.stringify(assembled);
    let before = "";
    try {
      before = fs.readFileSync(file(dir), "utf8");
    } catch {
      void 0;
    }
    if (before !== text) {
      const tmp = `${file(dir)}.tmp`;
      fs.writeFileSync(tmp, text);
      fs.renameSync(tmp, file(dir));
    }
    fs.writeFileSync(stamp(dir), String(now));
    return before !== text;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
