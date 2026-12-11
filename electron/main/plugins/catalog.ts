import fs from "node:fs";
import path from "node:path";
import { isSafeRelativeFile, isCompatibleWith, parseManifest, requiresNewerBrowser, validateManifest, type PluginManifest } from "./manifest";
import { verifyDir } from "./signing";
import { readZip } from "./zip";

export const OWNER = "rayder-dev";
const TOPIC = "drift-plugin";
const MAX_REPOS = 30;
const MAX_ZIP_BYTES = 5 * 1024 * 1024;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_ENTRIES = 300;
const CACHE_TTL_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 30_000;

export interface AvailablePlugin {
  repo: string;
  tag: string;
  manifest: PluginManifest;
}

let cache: { at: number; plugins: AvailablePlugin[] } | null = null;

function isPlainToken(s: string, max: number): boolean {
  return s.length > 0 && s.length <= max && !s.startsWith(".") && /^[A-Za-z0-9._-]+$/.test(s);
}

async function get(url: string, accept?: string): Promise<Response> {
  if (!url.startsWith("https://")) throw new Error("only https addresses are fetched");
  const response = await fetch(url, {
    headers: { "User-Agent": "Drift-Browser", ...(accept ? { Accept: accept } : {}) },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status === 403 || response.status === 429) throw new Error("GitHub is limiting requests right now, try again later");
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response;
}

async function latestTag(repo: string): Promise<string> {
  const release = (await (await get(`https://api.github.com/repos/${OWNER}/${repo}/releases/latest`, "application/vnd.github+json")).json()) as { tag_name?: unknown };
  const tag = release.tag_name;
  if (typeof tag !== "string") throw new Error("release has no tag");
  if (!isPlainToken(tag, 64)) throw new Error(`unexpected release tag ${JSON.stringify(tag)}`);
  return tag;
}

async function manifestAt(repo: string, tag: string, appVersion: string): Promise<PluginManifest> {
  const response = await get(`https://raw.githubusercontent.com/${OWNER}/${repo}/${tag}/plugin.json`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_FILE_BYTES) throw new Error("plugin.json is implausibly large");
  const text = bytes.toString("utf8");
  const min = requiresNewerBrowser(text, appVersion);
  if (min) throw new Error(`needs browser version ${min} or newer`);
  const manifest = parseManifest(text);
  validateManifest(manifest);
  return manifest;
}

export async function listAvailable(refresh: boolean, appVersion: string): Promise<AvailablePlugin[]> {
  if (!refresh && cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.plugins;
  const found = (await (await get(`https://api.github.com/users/${OWNER}/repos?type=owner&per_page=100`, "application/vnd.github+json")).json()) as {
    name?: unknown;
    topics?: unknown;
    archived?: unknown;
    owner?: { login?: unknown };
  }[];
  const out: AvailablePlugin[] = [];
  for (const item of found.filter((i) => Array.isArray(i.topics) && i.topics.includes(TOPIC)).slice(0, MAX_REPOS)) {
    const repo = item.name;
    const owner = item.owner?.login;
    if (typeof repo !== "string" || typeof owner !== "string") continue;
    if (owner.toLowerCase() !== OWNER || item.archived === true || !isPlainToken(repo, 100)) continue;
    try {
      const tag = await latestTag(repo);
      const manifest = await manifestAt(repo, tag, appVersion);
      if (isCompatibleWith(manifest, appVersion)) out.push({ repo, tag, manifest });
    } catch (e) {
      console.info(`plugin ${repo} skipped: ${(e as Error).message}`);
    }
  }
  cache = { at: Date.now(), plugins: out };
  return out;
}

export function extractFlat(zip: Buffer, dest: string): void {
  let wroteManifest = false;
  for (const entry of readZip(zip, { maxEntries: MAX_ENTRIES, maxFileBytes: MAX_FILE_BYTES })) {
    const parts = entry.name.split("/");
    if (parts.length !== 2) continue;
    const leaf = parts[1];
    if (!isSafeRelativeFile(leaf)) continue;
    fs.writeFileSync(path.join(dest, leaf), entry.data);
    wroteManifest ||= leaf === "plugin.json";
  }
  if (!wroteManifest) throw new Error("the release has no plugin.json at its top level");
}

export async function downloadLatest(repo: string, dest: string): Promise<void> {
  if (!isPlainToken(repo, 100)) throw new Error("invalid repository name");
  const tag = await latestTag(repo);
  const response = await get(`https://api.github.com/repos/${OWNER}/${repo}/zipball/${tag}`);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > MAX_ZIP_BYTES) throw new Error("plugin archive is implausibly large");
    chunks.push(Buffer.from(chunk));
  }
  extractFlat(Buffer.concat(chunks), dest);
  verifyDir(dest);
}
