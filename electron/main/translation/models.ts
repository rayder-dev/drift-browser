import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isPlainFileName } from "../lib/safeName";

const RECORDS_URL = "https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-models/records";
const SERVER_URL = "https://firefox.settings.services.mozilla.com/v1/";
const BASE_MODEL_MIN_BYTES = 30 * 1024 * 1024;
const CATALOGUE_TTL_MS = 60 * 60 * 1000;
const COMPLETE_MARKER = ".release";

interface Attachment {
  location: string;
  hash: string;
  size: number;
}
export interface ModelRecord {
  name: string;
  fromLang?: string;
  toLang?: string;
  fileType?: string;
  version?: string;
  attachment: Attachment;
}

export interface ModelEntry {
  from: string;
  to: string;
  downloaded: boolean;
  sizeBytes: number;
}

export type Route = "direct" | "pivot";

const isLanguageCode = (code: string): boolean => code.length >= 1 && code.length <= 8 && /^[A-Za-z-]+$/.test(code);

export function modelDir(root: string, source: string, target: string): string {
  const name = isLanguageCode(source) && isLanguageCode(target) ? `${source}${target}` : ".invalid";
  return path.join(root, name);
}

export function isDownloaded(root: string, source: string, target: string): boolean {
  let names: string[];
  try {
    names = fs.readdirSync(modelDir(root, source, target));
  } catch {
    return false;
  }
  const model = names.some((n) => n.startsWith("model.") && n.endsWith(".bin"));
  const vocab = names.some((n) => n.startsWith("vocab.") && n.endsWith(".spm"));
  return model && vocab && names.some((n) => n === COMPLETE_MARKER || n === "config.yml");
}

const releaseKey = (version: string | undefined): number[] =>
  (version ?? "").split(".").map((part) => Number.parseInt(part.replace(/^[^0-9]+/, ""), 10) || 0);

function compareKeys(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export function selectFiles(records: ModelRecord[], source: string, target: string): ModelRecord[] | null {
  const pair = records.filter((r) => r.fromLang === source && r.toLang === target && isPlainFileName(r.name));
  const of = (kind: string, version: string | undefined) => pair.find((r) => r.fileType === kind && r.version === version);
  const tiny = (r: ModelRecord) => r.attachment.size < BASE_MODEL_MIN_BYTES;
  const models = pair
    .filter((r) => r.fileType === "model")
    .sort((a, b) => Number(tiny(b)) - Number(tiny(a)) || compareKeys(releaseKey(b.version), releaseKey(a.version)));
  for (const model of models) {
    const vocab = of("vocab", model.version);
    if (!vocab) continue;
    const lex = of("lex", model.version);
    return lex ? [model, vocab, lex] : [model, vocab];
  }
  return null;
}

async function getJson<T>(url: string, timeoutMs: number): Promise<T> {
  if (!url.startsWith("https://")) throw new Error("only https addresses are fetched");
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`network error: HTTP ${response.status}`);
  return (await response.json()) as T;
}

interface RawEntry {
  from: string;
  to: string;
  size: number;
}

let catalogueCache: { at: number; entries: RawEntry[] } | null = null;

const FAILURE_BACKOFF_MS = 60_000;
let catalogueFailedAt = 0;

async function catalogue(): Promise<RawEntry[]> {
  if (catalogueCache && Date.now() - catalogueCache.at < CATALOGUE_TTL_MS) return catalogueCache.entries;
  if (Date.now() - catalogueFailedAt < FAILURE_BACKOFF_MS) {
    if (catalogueCache) return catalogueCache.entries;
    throw new Error("the translation catalogue cannot be reached right now");
  }
  let data: ModelRecord[];
  try {
    ({ data } = await getJson<{ data: ModelRecord[] }>(RECORDS_URL, 60_000));
  } catch (e) {
    catalogueFailedAt = Date.now();
    if (catalogueCache) return catalogueCache.entries;
    throw e;
  }
  catalogueFailedAt = 0;
  const pairs = new Map<string, [string, string]>();
  for (const r of data) if (r.fromLang && r.toLang) pairs.set(`${r.fromLang}\0${r.toLang}`, [r.fromLang, r.toLang]);
  const entries: RawEntry[] = [];
  for (const [from, to] of [...pairs.values()].sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]))) {
    const files = selectFiles(data, from, to);
    if (files) entries.push({ from, to, size: files.reduce((sum, f) => sum + f.attachment.size, 0) });
  }
  catalogueCache = { at: Date.now(), entries };
  return entries;
}

export async function warmCatalogue(): Promise<void> {
  try {
    const entries = await catalogue();
    console.info(`translation catalogue warmed: ${entries.length} directions`);
  } catch (e) {
    console.warn(`could not warm translation catalogue: ${(e as Error).message}`);
  }
}

export async function listAvailable(root: string): Promise<ModelEntry[]> {
  return (await catalogue()).map((e) => ({ from: e.from, to: e.to, downloaded: isDownloaded(root, e.from, e.to), sizeBytes: e.size }));
}

export async function route(source: string, target: string, root?: string): Promise<Route | null> {
  if (source === target) return null;
  let entries: RawEntry[];
  try {
    entries = await catalogue();
  } catch {
    if (root === undefined) return null;
    if (isDownloaded(root, source, target)) return "direct";
    if (source !== "en" && target !== "en" && isDownloaded(root, source, "en") && isDownloaded(root, "en", target)) return "pivot";
    return null;
  }
  const has = (from: string, to: string) => entries.some((e) => e.from === from && e.to === to);
  if (has(source, target)) return "direct";
  if (source !== "en" && target !== "en" && has(source, "en") && has("en", target)) return "pivot";
  return null;
}

export function legs(source: string, target: string, r: Route): [string, string][] {
  return r === "direct" ? [[source, target]] : [[source, "en"], ["en", target]];
}

export function listDownloaded(root: string): ModelEntry[] {
  let names: string[];
  try {
    names = fs.readdirSync(root);
  } catch {
    return [];
  }
  const out: ModelEntry[] = [];
  for (const name of names) {
    if (!/^[a-z]{4}$/.test(name)) continue;
    const from = name.slice(0, 2);
    const to = name.slice(2);
    if (!isDownloaded(root, from, to)) continue;
    let sizeBytes = 0;
    try {
      for (const f of fs.readdirSync(path.join(root, name), { withFileTypes: true })) {
        if (f.isFile()) sizeBytes += fs.statSync(path.join(root, name, f.name)).size;
      }
    } catch {
      continue;
    }
    out.push({ from, to, downloaded: true, sizeBytes });
  }
  return out.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
}

export function remove(root: string, source: string, target: string): boolean {
  const dir = modelDir(root, source, target);
  if (!fs.existsSync(dir)) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}

const inFlight = new Map<string, Promise<unknown>>();

export async function download(root: string, source: string, target: string, onProgress: (done: number, total: number) => void): Promise<string> {
  const key = `${source}${target}`;
  while (inFlight.has(key)) await inFlight.get(key)!.catch(() => undefined);
  if (isDownloaded(root, source, target)) return modelDir(root, source, target);
  const work = downloadNow(root, source, target, onProgress);
  inFlight.set(key, work);
  try {
    return await work;
  } finally {
    inFlight.delete(key);
  }
}

async function downloadNow(root: string, source: string, target: string, onProgress: (done: number, total: number) => void): Promise<string> {
  const { data } = await getJson<{ data: ModelRecord[] }>(RECORDS_URL, 120_000);
  const baseUrl = (await getJson<{ capabilities: { attachments: { base_url: string } } }>(SERVER_URL, 60_000)).capabilities.attachments.base_url;
  if (typeof baseUrl !== "string" || !baseUrl.startsWith("https://")) throw new Error("the model server gave an address that is not https");
  const wanted = selectFiles(data, source, target);
  if (!wanted) throw new Error(`no model published for ${source}-${target}`);

  const dir = modelDir(root, source, target);
  fs.mkdirSync(dir, { recursive: true });
  const total = wanted.reduce((sum, r) => sum + r.attachment.size, 0);
  let done = 0;
  onProgress(0, total);
  fs.rmSync(path.join(dir, COMPLETE_MARKER), { force: true });

  for (const record of wanted) {
    const dest = path.join(dir, record.name);
    const whole = (() => {
      try {
        const bytes = fs.readFileSync(dest);
        return bytes.length === record.attachment.size && sha256Hex(bytes) === record.attachment.hash;
      } catch {
        return false;
      }
    })();
    if (whole) {
      done += record.attachment.size;
      onProgress(done, total);
      continue;
    }
    const response = await fetch(`${baseUrl}${record.attachment.location}`, { signal: AbortSignal.timeout(600_000) });
    if (!response.ok || !response.body) throw new Error(`network error: HTTP ${response.status}`);
    const chunks: Buffer[] = [];
    let got = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      chunks.push(Buffer.from(chunk));
      got += chunk.length;
      if (got > record.attachment.size) throw new Error(`${record.name} is larger than it should be`);
      onProgress(Math.min(total, done + got), total);
    }
    const bytes = Buffer.concat(chunks);
    if (sha256Hex(bytes) !== record.attachment.hash) throw new Error(`checksum mismatch for ${record.name}`);
    const tmp = `${dest}.part`;
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, dest);
    done += record.attachment.size;
    onProgress(done, total);
  }
  fs.writeFileSync(path.join(dir, COMPLETE_MARKER), wanted[0].version ?? "unversioned");
  return dir;
}

const sha256Hex = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
