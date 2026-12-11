import { createDecipheriv } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { shell } from "electron";
import { getDomain } from "tldts";
import type { Settings } from "../settings/settings";
import { Failure } from "./failure";
import { audioRendition, hlsProtection, mpdProtection, parseHls, pickVariant, variantLabel, type Playlist, type Protection, type Segment } from "./manifest";
import type { MediaCandidate } from "./mediaSniffer";
import { isExecutable, markAsDownloaded, uniqueDownloadPath } from "./safety";
import type { DownloadSource, DownloadsStore } from "./storage";
import { spawn, type ChildProcess } from "node:child_process";
import { fetchingNote, runTool, type Tool, type Tools } from "./tools";

const PROGRESS_INTERVAL_MS = 200;
const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
const SEGMENT_CONCURRENCY = 6;
const SEGMENT_ATTEMPTS = 3;
const FETCH_TIMEOUT_MS = 60_000;

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
};

const oneLine = (v: string): string => [...v].filter((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127).join("");

export class Headers {
  private readonly cookieHost: string | null;

  constructor(
    readonly referer: string | null = null,
    readonly origin: string | null = null,
    private readonly cookie = "",
    cookieUrl = "",
  ) {
    this.cookieHost = cookie === "" ? null : hostOf(cookieUrl);
  }

  cookieFor(url: string): string | null {
    if (!this.cookieHost || this.cookie === "") return null;
    const host = hostOf(url);
    if (!host) return null;
    return host === this.cookieHost || host.endsWith(`.${this.cookieHost}`) ? this.cookie : null;
  }

  allows(url: string): boolean {
    const target = hostOf(url);
    if (!target || !isLocalHost(target)) return true;
    const page = this.referer ? hostOf(this.referer) : null;
    return page !== null && isLocalHost(page);
  }

  forUrl(url: string): Record<string, string> {
    const out: Record<string, string> = {};
    if (this.referer) out.Referer = oneLine(this.referer);
    if (this.origin) out.Origin = oneLine(this.origin);
    const cookie = this.cookieFor(url);
    if (cookie) out.Cookie = oneLine(cookie);
    return out;
  }

  ffmpegBlock(urls: string[], withCookie = true): string {
    let block = "";
    if (this.referer) block += `Referer: ${oneLine(this.referer)}\r\n`;
    if (this.origin) block += `Origin: ${oneLine(this.origin)}\r\n`;
    if (withCookie && urls.length > 0 && urls.every((u) => this.cookieFor(u) !== null)) block += `Cookie: ${oneLine(this.cookie)}\r\n`;
    return block;
  }
}

export interface JobRequest {
  id: string;
  source: Exclude<DownloadSource, "direct">;
  url: string;
  pageUrl: string | null;
  pageCookie: string;
  variantUrl: string | null;
  dest: string;
  headers: Headers;
  userAgent: string;
}

interface Done {
  part: string;
  dest: string;
  bytes: number;
  cleanup: string | null;
}

export const partPath = (dest: string): string => `${dest}.part`;

export interface JobDeps {
  store: DownloadsStore;
  notify: (event: string, payload: unknown) => void;
  tools: Tools;
  settings: () => Settings;
}

class Aborted extends Error {}

export function isLocalHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".lan")) return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h);
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(mapped ? mapped[1] : h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (h.includes(":")) return h === "::1" || h === "::" || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h);
  return false;
}

const LOCAL_STREAM = "a stream on a public page may not point into the local network";

function requireHttp(url: string): void {
  let ok = false;
  try {
    const p = new URL(url).protocol;
    ok = p === "http:" || p === "https:";
  } catch {
    void 0;
  }
  if (!ok) throw Failure.noStream("only http and https streams are downloaded");
}

const netError = (e: unknown): Failure => (e instanceof Failure ? e : Failure.network(e instanceof Error ? e.message : String(e)));

const MAX_REDIRECTS = 10;

export async function fetchFollowing(url: string, headers: Headers, extra: Record<string, string>, signal: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<Response> {
  let current = url;
  for (let hop = 0; ; hop++) {
    requireHttp(current);
    if (!headers.allows(current)) throw Failure.noStream(LOCAL_STREAM);
    const response = await fetchImpl(current, { headers: { ...headers.forUrl(current), ...extra }, signal, redirect: "manual" });
    const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
    if (!location) return response;
    void response.body?.cancel().catch(() => undefined);
    if (hop >= MAX_REDIRECTS) throw Failure.network("too many redirects");
    try {
      current = new URL(location, current).href;
    } catch {
      throw Failure.network("the server redirected to an address that is not one");
    }
  }
}

async function getText(url: string, headers: Headers, signal: AbortSignal): Promise<string> {
  if (!headers.allows(url)) throw Failure.noStream(LOCAL_STREAM);
  let response: Response;
  try {
    response = await fetchFollowing(url, headers, {}, anySignal(signal, FETCH_TIMEOUT_MS));
  } catch (e) {
    if (signal.aborted) throw new Aborted();
    throw netError(e);
  }
  if (!response.ok) throw Failure.http(response.status, response.statusText);
  const bytes = await readCapped(response, MAX_MANIFEST_BYTES, "the playlist is too large to be one");
  return bytes.toString("utf8");
}

const MAX_SEGMENT_BYTES = 256 * 1024 * 1024;

async function readCapped(response: Response, max: number, tooLarge: string): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) throw Failure.noStream(tooLarge);
  if (!response.body) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.length;
    if (total > max) throw Failure.noStream(tooLarge);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function killTree(child: ChildProcess): void {
  if (process.platform === "win32" && child.pid) {
    try {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => child.kill());
      return;
    } catch {
      void 0;
    }
  }
  child.kill();
}

function anySignal(parent: AbortSignal, ms: number): AbortSignal {
  return AbortSignal.any([parent, AbortSignal.timeout(ms)]);
}

async function fetchBytes(url: string, headers: Headers, range: [number, number] | null, signal: AbortSignal): Promise<Buffer> {
  requireHttp(url);
  if (!headers.allows(url)) throw Failure.noStream(LOCAL_STREAM);
  let last = Failure.network("no attempt was made");
  let wait = 1000;
  for (let attempt = 0; attempt < SEGMENT_ATTEMPTS; attempt++) {
    if (attempt > 0) await sleep(wait, signal);
    const extra: Record<string, string> = range ? { Range: `bytes=${range[1]}-${range[1] + range[0] - 1}` } : {};
    try {
      const response = await fetchFollowing(url, headers, extra, anySignal(signal, FETCH_TIMEOUT_MS * 2));
      if (response.ok && range && response.status !== 206) {
        last = Failure.network("the server does not serve a part of a file");
        break;
      }
      if (response.ok) return await readCapped(response, MAX_SEGMENT_BYTES, "a piece of the stream is larger than any piece should be");
      const failure = Failure.http(response.status, response.statusText);
      if (response.status === 429 || response.status === 408) {
        const asked = Number(response.headers.get("retry-after"));
        wait = Number.isFinite(asked) && asked > 0 ? Math.min(asked * 1000, 10_000) : 3000;
        last = failure;
        continue;
      }
      if (response.status >= 400 && response.status < 500) throw failure;
      last = failure;
    } catch (e) {
      if (signal.aborted) throw new Aborted();
      if (e instanceof Failure && (e.code.startsWith("http_4") || e.isFinal())) throw e;
      last = netError(e);
    }
  }
  throw last;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Aborted());
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new Aborted());
    }, { once: true });
  });
}

export function decryptSegment(data: Buffer, key: Buffer, iv: Buffer): Buffer {
  try {
    const decipher = createDecipheriv("aes-128-cbc", key, iv);
    return Buffer.concat([decipher.update(data), decipher.final()]);
  } catch {
    throw Failure.network("a segment did not decrypt with its key");
  }
}

function protectionFailure(p: Protection, scheme: string): Failure {
  return p.kind === "drm" ? Failure.drm(p.system) : Failure.unsupported(`${scheme}: SAMPLE-AES encryption`);
}

function mostInformative(first: Failure | null, last: Failure): Failure {
  return first && first.anotherMethodMayWork() && !first.code.startsWith("tool_") ? first : last;
}

export function hlsAddresses(text: string, base: string): string[] | null {
  let playlist: Playlist;
  try {
    playlist = parseHls(text, base);
  } catch {
    return null;
  }
  if (playlist.kind !== "media") return null;
  const out = playlist.segments.map((s) => s.url);
  if (playlist.init) out.push(playlist.init.url);
  for (const s of playlist.segments) if (s.key?.uri) out.push(s.key.uri);
  return out;
}

export function ffmpegArgs(inputs: string[], headers: Headers, userAgent: string, container: string, out: string, cookieAllowed: boolean): string[] {
  const args = ["-hide_banner", "-nostdin", "-loglevel", "error", "-nostats", "-progress", "pipe:1", "-y"];
  const block = headers.ffmpegBlock(inputs, cookieAllowed);
  for (const input of inputs) {
    args.push("-user_agent", userAgent);
    if (block !== "") args.push("-headers", block);
    args.push("-allowed_extensions", "ALL", "-protocol_whitelist", "http,https,tcp,tls,crypto", "-i", input);
  }
  if (inputs.length === 2) args.push("-map", "0:v:0", "-map", "1:a:0");
  args.push("-sn", "-dn", "-c", "copy", "-f", container, out);
  return args;
}

export function failureFromFfmpeg(lines: string[]): Failure {
  const tail = [...lines].reverse().find((l) => l.trim() !== "") ?? "";
  for (const line of lines) {
    const lower = line.toLowerCase();
    for (const marker of ["server returned ", "http error "]) {
      const at = lower.indexOf(marker);
      if (at < 0) continue;
      const digits = /^\d+/.exec(lower.slice(at + marker.length))?.[0] ?? "";
      const status = Number(digits);
      if (status >= 400 && status < 600) return Failure.http(status, line.slice(at + marker.length + digits.length).trim());
    }
  }
  return Failure.toolFailed("ffmpeg", tail);
}

export function needsAnotherContainer(lines: string[]): boolean {
  return lines.some((l) => {
    const s = l.toLowerCase();
    return s.includes("not currently supported in container") || s.includes("could not find tag for codec");
  });
}

export function parseYtdlpProgress(line: string): [number, number | null] | null {
  if (!line.startsWith("DRIFT ")) return null;
  const [downloaded, total, estimate] = line.slice(6).trim().split(/\s+/);
  const num = (s: string | undefined) => (s !== undefined && Number.isFinite(Number(s)) && s !== "NA" ? Math.trunc(Number(s)) : null);
  const d = num(downloaded);
  if (d === null) return null;
  return [d, num(total) ?? num(estimate)];
}

export function failureFromYtdlp(error: string): Failure {
  const lower = error.toLowerCase();
  if (/\bdrm\b/.test(lower)) return Failure.drm("the site protects this video with DRM");
  const at = lower.indexOf("http error ");
  if (at >= 0) {
    const status = Number(/^\d+/.exec(lower.slice(at + 11))?.[0]);
    if (Number.isFinite(status)) return Failure.http(status, "");
  }
  if (lower.includes("unsupported url") || lower.includes("no video formats")) return Failure.noStream(error);
  return Failure.toolFailed("ytdlp", error);
}

export function netscapeCookieFile(header: string, pageUrl: string, expires: number): string | null {
  const host = hostOf(pageUrl);
  if (!host) return null;
  const domain = getDomain(host, { allowPrivateDomains: true }) ?? host;
  let out = "# Netscape HTTP Cookie File\n";
  let any = false;
  for (const pair of header.split(";")) {
    const eq = pair.trim().indexOf("=");
    if (eq < 0) continue;
    const name = pair.trim().slice(0, eq);
    const value = pair.trim().slice(eq + 1);
    // eslint-disable-next-line no-control-regex
    if (name === "" || /[\u0000-\u001f\u007f]/.test(name + value)) continue;
    out += `.${domain}\tTRUE\t/\tFALSE\t${expires}\t${name}\t${value}\n`;
    any = true;
  }
  return any ? out : null;
}

function largestFileIn(dir: string): string | null {
  let best: { size: number; file: string } | null = null;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || entry.name.endsWith(".part") || entry.name.endsWith(".ytdl")) continue;
    const file = path.join(dir, entry.name);
    const size = fs.statSync(file).size;
    if (!best || size > best.size) best = { size, file };
  }
  return best?.file ?? null;
}

const RESERVED_NAMES = new Set(["con", "prn", "aux", "nul", ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`), ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`)]);

export function sanitizeFileName(raw: string): string {
  const cleaned = [...raw].map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 || '<>:"/\\|?*'.includes(c) ? " " : c)).join("");
  let name = [...cleaned.split(/\s+/).filter(Boolean).join(" ")].slice(0, 120).join("");
  name = name.replace(/^[. ]+|[. ]+$/g, "");
  const stem = (name.split(".")[0] ?? "").trimEnd().toLowerCase();
  return name === "" || RESERVED_NAMES.has(stem) ? "video" : name;
}

function extensionFor(url: string, contentType: string): string {
  let ext = "";
  try {
    const p = new URL(url).pathname;
    ext = p.includes(".") ? p.slice(p.lastIndexOf(".") + 1).toLowerCase() : "";
  } catch {
    void 0;
  }
  for (const known of ["mp4", "webm", "mkv", "mov", "m4v", "flv", "avi", "mp3", "m4a", "ogg", "opus", "wav", "flac"]) if (ext === known) return known;
  switch (contentType.split(";")[0].trim()) {
    case "video/webm": return "webm";
    case "video/x-matroska": return "mkv";
    case "video/quicktime": return "mov";
    case "audio/mpeg": return "mp3";
    case "audio/mp4":
    case "audio/x-m4a": return "m4a";
    case "audio/ogg":
    case "application/ogg": return "ogg";
    case "audio/wav":
    case "audio/x-wav": return "wav";
    case "audio/flac": return "flac";
    default: return "mp4";
  }
}

export function fileNameFor(title: string | null | undefined, url: string, source: DownloadSource, contentType: string): string {
  const extension = source === "direct" ? extensionFor(url, contentType) : "mp4";
  const fromTitle = title ? sanitizeFileName(title) : "video";
  let stem = fromTitle;
  if (fromTitle === "video") {
    try {
      const last = new URL(url).pathname.split("/").filter(Boolean).pop() ?? "";
      let decoded = last;
      try {
        decoded = decodeURIComponent(last);
      } catch {
        void 0;
      }
      stem = last === "" ? "video" : sanitizeFileName(decoded.includes(".") ? decoded.slice(0, decoded.lastIndexOf(".")) : decoded);
    } catch {
      stem = "video";
    }
  }
  return `${stem}.${extension}`;
}

export interface ProbeVariant {
  url: string;
  label: string;
  bandwidth: number;
  height: number | null;
}
export interface Probe {
  protection: "drm" | "unsupported" | null;
  variants: ProbeVariant[];
}

export async function probe(candidate: MediaCandidate, headers: Headers): Promise<Probe> {
  if (candidate.kind === "direct") return { protection: null, variants: [] };
  let text: string;
  try {
    text = await getText(candidate.url, headers, new AbortController().signal);
  } catch {
    return { protection: null, variants: [] };
  }
  if (candidate.kind === "dash") return { protection: mpdProtection(text) ? "drm" : null, variants: [] };
  const p = hlsProtection(text);
  const protection = p ? (p.kind === "drm" ? "drm" : "unsupported") : null;
  let variants: ProbeVariant[] = [];
  try {
    const playlist = parseHls(text, candidate.url);
    if (playlist.kind === "master") variants = playlist.variants.map((v) => ({ url: v.url, label: variantLabel(v), bandwidth: v.bandwidth, height: v.height }));
  } catch {
    void 0;
  }
  variants.sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || b.bandwidth - a.bandwidth);
  return { protection, variants };
}

interface Running {
  abort: AbortController;
  finished: Promise<void>;
}

export class JobRunner {
  private readonly running = new Map<string, Running>();
  private readonly requests = new Map<string, JobRequest>();

  constructor(private readonly deps: JobDeps) {
    try {
      for (const name of fs.readdirSync(deps.tools.dir)) {
        if (/^cookies-.+\.txt$/.test(name)) fs.rmSync(path.join(deps.tools.dir, name), { force: true });
      }
    } catch {
      void 0;
    }
  }

  owns(id: string): boolean {
    return this.requests.has(id);
  }

  start(req: JobRequest): void {
    this.requests.set(req.id, req);
    void this.launch(req);
  }

  resume(id: string): void {
    const req = this.requests.get(id);
    if (!req) return;
    const entry = this.deps.store.get(id);
    if (!entry || entry.state === "completed" || entry.state === "cancelled") return;
    this.deps.store.setState(id, "inProgress");
    this.deps.store.setFailure(id, null, null);
    this.deps.notify("downloads-changed", null);
    void this.launch(req);
  }

  async pause(id: string): Promise<void> {
    const entry = this.deps.store.get(id);
    if (!entry || entry.state === "completed" || entry.state === "cancelled") return;
    this.deps.store.setState(id, "paused");
    this.deps.notify("downloads-changed", null);
    await this.stop(id);
  }

  async cancel(id: string): Promise<void> {
    const entry = this.deps.store.get(id);
    if (entry?.state === "completed") return;
    await this.stop(id);
    this.deps.store.setState(id, "cancelled");
    this.deps.notify("downloads-changed", null);
    if (entry) {
      try {
        fs.rmSync(partPath(entry.path), { force: true });
        fs.rmSync(path.join(path.dirname(entry.path), `.drift-${id}`), { recursive: true, force: true });
      } catch (e) {
        console.warn(`could not remove what the cancelled download ${id} left behind:`, e);
      }
    }
  }

  forget(id: string): void {
    void this.stop(id);
    this.requests.delete(id);
  }

  stopAll(): void {
    for (const r of this.running.values()) r.abort.abort();
  }

  private async stop(id: string): Promise<void> {
    const r = this.running.get(id);
    if (!r) return;
    r.abort.abort();
    await r.finished;
  }

  private readonly starting = new Set<string>();

  private async launch(req: JobRequest): Promise<void> {
    const previous = this.running.get(req.id);
    if (this.starting.has(req.id) || (previous && !previous.abort.signal.aborted)) return;
    this.starting.add(req.id);
    try {
      if (previous) {
        await previous.finished;
        if (this.deps.store.get(req.id)?.state !== "inProgress") return;
      }
      const abort = new AbortController();
      const finished = this.execute(req, abort.signal).finally(() => {
        if (this.running.get(req.id)?.abort === abort) this.running.delete(req.id);
      });
      this.running.set(req.id, { abort, finished });
    } finally {
      this.starting.delete(req.id);
    }
  }

  private note(id: string, note: string | null): void {
    this.deps.store.setNote(id, note);
    this.deps.notify("downloads-changed", null);
  }

  private progressReporter(id: string): (received: number, total: number | null, force?: boolean) => void {
    let last = Date.now() - PROGRESS_INTERVAL_MS;
    return (received, total, force = false) => {
      if (!force && Date.now() - last < PROGRESS_INTERVAL_MS) return;
      last = Date.now();
      this.deps.store.updateProgress(id, received, total);
      this.deps.notify("download-progress", { id, receivedBytes: received, totalBytes: total });
    };
  }

  private reservedPaths(exceptId: string): Set<string> {
    const live = new Set(["inProgress", "paused", "interrupted"]);
    return new Set(
      this.deps.store
        .list()
        .filter((e) => e.id !== exceptId && live.has(e.state))
        .map((e) => e.path),
    );
  }

  private retarget(id: string, dest: string, extension: string): string {
    if (path.extname(dest).slice(1).toLowerCase() === extension) return dest;
    const dir = path.dirname(dest);
    const stem = path.basename(dest, path.extname(dest)) || "video";
    const next = uniqueDownloadPath(dir, `${stem}.${extension}`, this.reservedPaths(id));
    fs.rmSync(partPath(dest), { force: true });
    this.deps.store.renameTarget(id, next, path.basename(next));
    return next;
  }

  private async execute(req: JobRequest, signal: AbortSignal): Promise<void> {
    const { store } = this.deps;
    store.setFailure(req.id, null, null);
    try {
      const done = req.source === "hls" ? await this.runHls(req, signal) : req.source === "dash" ? await this.runDash(req, signal) : await this.runPage(req, signal);
      store.setNote(req.id, null);
      this.finalize(req.id, done, req.url);
    } catch (e) {
      store.setNote(req.id, null);
      if (signal.aborted || e instanceof Aborted) return;
      const failure = e instanceof Failure ? e : Failure.toolFailed("job", e instanceof Error ? e.message : String(e));
      console.info(`media job ${req.id} failed: ${failure.code} (${failure.detail ?? ""})`);
      store.setFailure(req.id, failure.code, failure.detail);
      store.setState(req.id, "failed");
      this.deps.notify("downloads-changed", null);
      const entry = store.get(req.id);
      if (entry) {
        try {
          fs.rmSync(partPath(entry.path), { force: true });
        } catch {
          void 0;
        }
      }
    }
  }

  private finalize(id: string, done: Done, sourceUrl: string): void {
    const { store } = this.deps;
    let dest = done.dest;
    try {
      if (fs.existsSync(dest)) dest = uniqueDownloadPath(path.dirname(dest), path.basename(dest), this.reservedPaths(id));
      fs.renameSync(done.part, dest);
    } catch (e) {
      console.warn(`could not move the finished download into place: ${e instanceof Error ? e.message : String(e)}`);
      const total = store.get(id)?.totalBytes ?? null;
      store.updateProgress(id, done.bytes, total);
      store.setFailure(id, "disk", e instanceof Error ? e.message : String(e));
      store.setState(id, "failed");
      this.deps.notify("downloads-changed", null);
      return;
    }
    if (done.cleanup) {
      try {
        fs.rmSync(done.cleanup, { recursive: true, force: true });
      } catch (e) {
        console.warn(`could not remove the work folder ${done.cleanup}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    markAsDownloaded(dest, sourceUrl);
    const filename = path.basename(dest);
    store.finish(id, dest, filename);
    this.deps.notify("downloads-changed", null);
    if (this.deps.settings().openDownloadWhenDone) {
      if (isExecutable(filename)) console.info(`not auto-opening ${dest}: it is executed rather than opened`);
      else void shell.openPath(dest).then((err) => err && console.warn(`could not open the finished download: ${err}`));
    }
  }

  private async runHls(req: JobRequest, signal: AbortSignal): Promise<Done> {
    requireHttp(req.url);
    let refused: Failure | null = null;
    let plan: { videoUrl: string; audioUrl: string | null; mediaText: string | null; audioText?: string | null } | null = null;

    try {
      const text = await getText(req.url, req.headers, signal);
      const protection = hlsProtection(text);
      if (protection) throw protectionFailure(protection, "HLS");
      const playlist = parseHls(text, req.url);
      if (playlist.kind === "master") {
        const variant = pickVariant(playlist.variants, req.variantUrl);
        if (!variant) throw Failure.noStream("the playlist lists no streams");
        const audioUrl = audioRendition(variant, playlist.renditions)?.uri ?? null;
        let mediaText: string | null = null;
        let audioText: string | null = null;
        try {
          mediaText = await getText(variant.url, req.headers, signal);
          const p = hlsProtection(mediaText);
          if (p) throw protectionFailure(p, "HLS");
          if (audioUrl && audioUrl !== variant.url) {
            audioText = await getText(audioUrl, req.headers, signal);
            const audioProtection = hlsProtection(audioText);
            if (audioProtection) throw protectionFailure(audioProtection, "HLS");
          }
        } catch (e) {
          if (e instanceof Failure && e.isFinal()) throw e;
          if (signal.aborted) throw new Aborted();
          refused = netError(e);
          mediaText = null;
        }
        plan = { videoUrl: variant.url, audioUrl, mediaText, audioText: audioUrl && audioUrl !== variant.url ? audioText : mediaText };
      } else {
        plan = { videoUrl: req.url, audioUrl: null, mediaText: text };
      }
    } catch (e) {
      if (signal.aborted) throw new Aborted();
      if (e instanceof Failure && e.isFinal()) throw e;
      refused = e instanceof Failure ? e : Failure.noStream(e instanceof Error ? e.message : String(e));
    }

    const inputs = [plan?.videoUrl ?? req.url];
    if (plan?.audioUrl) inputs.push(plan.audioUrl);
    const texts: [string, string | null | undefined][] = [[inputs[0], plan?.mediaText]];
    if (plan?.audioUrl) texts.push([plan.audioUrl, plan.audioText]);
    const cookieAllowed = texts.every(([base, text]) => {
      const addresses = text ? hlsAddresses(text, base) : null;
      return addresses !== null && addresses.every((u) => req.headers.cookieFor(u) !== null);
    });
    let last: Failure;
    try {
      return await this.ffmpegTier(req, inputs, cookieAllowed, signal);
    } catch (e) {
      if (e instanceof Aborted) throw e;
      const f = netError(e);
      if (f.isFinal()) throw f;
      last = f;
    }

    if (plan && !plan.audioUrl) {
      try {
        return await this.nativeHlsTier(req, plan, signal);
      } catch (e) {
        if (e instanceof Aborted) throw e;
        const f = netError(e);
        if (f.isFinal()) throw f;
        if (last.code.startsWith("tool_")) last = f;
      }
    }

    if (req.pageUrl) {
      try {
        return await this.ytdlpTier(req, req.pageUrl, signal);
      } catch (e) {
        if (e instanceof Aborted) throw e;
        const f = netError(e);
        if (f.isFinal()) throw f;
        last = f;
      }
    }
    throw mostInformative(refused, last);
  }

  private async nativeHlsTier(req: JobRequest, plan: { videoUrl: string; mediaText: string | null }, signal: AbortSignal): Promise<Done> {
    const text = plan.mediaText ?? (await getText(plan.videoUrl, req.headers, signal));
    const playlist: Playlist = parseHls(text, plan.videoUrl);
    if (playlist.kind !== "media") throw Failure.noStream("the variant is itself a master playlist");
    const { segments, init, ended } = playlist;
    if (segments.length === 0) throw Failure.noStream("the playlist lists no segments");
    if (!ended) throw Failure.unsupported("a live stream has no end to download");
    if (segments.some((s) => s.key && s.key.method !== "AES-128")) throw Failure.unsupported("the segments use an encryption this browser does not undo");

    const dest = this.retarget(req.id, req.dest, init ? "mp4" : "ts");
    const part = partPath(dest);
    const file = fs.openSync(part, "w");
    let written = 0;
    const progress = this.progressReporter(req.id);
    const keys = new Map<string, Buffer>();
    const stopFetching = new AbortController();
    const fetchSignal = AbortSignal.any([signal, stopFetching.signal]);
    try {
      const write = (bytes: Buffer) => {
        try {
          fs.writeSync(file, bytes);
        } catch (e) {
          throw Failure.disk((e as Error).message);
        }
        written += bytes.length;
      };
      if (init) write(await fetchBytes(init.url, req.headers, init.range, fetchSignal));

      const inFlight: Promise<Buffer>[] = [];
      let next = 0;
      for (let done = 0; done < segments.length; done++) {
        while (inFlight.length < SEGMENT_CONCURRENCY && next < segments.length) {
          const p = this.fetchSegment(req.headers, keys, segments[next++], fetchSignal);
          p.catch(() => undefined);
          inFlight.push(p);
        }
        write(await (inFlight.shift() as Promise<Buffer>));
        progress(written, Math.floor((written * segments.length) / (done + 1)));
      }
    } catch (e) {
      stopFetching.abort();
      fs.closeSync(file);
      fs.rmSync(part, { force: true });
      throw e;
    }
    fs.closeSync(file);
    progress(written, written, true);
    return { part, dest, bytes: written, cleanup: null };
  }

  private async fetchSegment(headers: Headers, keys: Map<string, Buffer>, segment: Segment, signal: AbortSignal): Promise<Buffer> {
    const data = await fetchBytes(segment.url, headers, segment.range, signal);
    if (!segment.key) return data;
    const uri = segment.key.uri;
    if (!uri) throw Failure.unsupported("an encrypted segment names no key");
    let key = keys.get(uri);
    if (!key) {
      key = await fetchBytes(uri, headers, null, signal);
      if (key.length !== 16) throw Failure.network("the key server did not answer with a key");
      keys.set(uri, key);
    }
    const iv = segment.key.iv ?? (() => {
      const b = Buffer.alloc(16);
      b.writeBigUInt64BE(BigInt(segment.sequence), 8);
      return b;
    })();
    return decryptSegment(data, key, iv);
  }

  private async runDash(req: JobRequest, signal: AbortSignal): Promise<Done> {
    requireHttp(req.url);
    let refused: Failure | null = null;
    try {
      const system = mpdProtection(await getText(req.url, req.headers, signal));
      if (system) throw Failure.drm(system);
    } catch (e) {
      if (signal.aborted) throw new Aborted();
      if (e instanceof Failure && e.isFinal()) throw e;
      refused = netError(e);
    }
    let last: Failure;
    try {
      return await this.ffmpegTier(req, [req.url], false, signal);
    } catch (e) {
      if (e instanceof Aborted) throw e;
      const f = netError(e);
      if (f.isFinal()) throw f;
      last = f;
    }
    if (req.pageUrl) {
      try {
        return await this.ytdlpTier(req, req.pageUrl, signal);
      } catch (e) {
        if (e instanceof Aborted) throw e;
        const f = netError(e);
        if (f.isFinal()) throw f;
        last = f;
      }
    }
    throw mostInformative(refused, last);
  }

  private async runPage(req: JobRequest, signal: AbortSignal): Promise<Done> {
    requireHttp(req.url);
    return this.ytdlpTier(req, req.url, signal);
  }

  private async tool(id: string, tool: Tool): Promise<string> {
    try {
      return await this.deps.tools.ensure(tool, () => this.note(id, fetchingNote(tool)));
    } finally {
      this.note(id, null);
    }
  }

  private async ffmpegTier(req: JobRequest, inputs: string[], cookieAllowed: boolean, signal: AbortSignal): Promise<Done> {
    for (const input of inputs) {
      requireHttp(input);
      if (!req.headers.allows(input)) throw Failure.noStream(LOCAL_STREAM);
    }
    const ffmpeg = await this.tool(req.id, "ffmpeg");
    let dest = req.dest;
    for (const [container, extension] of [["mp4", "mp4"], ["matroska", "mkv"]] as const) {
      dest = this.retarget(req.id, dest, extension);
      const part = partPath(dest);
      const outcome = await this.runFfmpeg(req, ffmpeg, inputs, cookieAllowed, container, part, signal);
      if (outcome.kind === "done") return { part, dest, bytes: outcome.bytes, cleanup: null };
      if (outcome.kind === "failed") throw outcome.failure;
    }
    throw Failure.toolFailed("ffmpeg", "no container could hold the stream's codecs");
  }

  private runFfmpeg(
    req: JobRequest,
    ffmpeg: string,
    inputs: string[],
    cookieAllowed: boolean,
    container: string,
    part: string,
    signal: AbortSignal,
  ): Promise<{ kind: "done"; bytes: number } | { kind: "wrongContainer" } | { kind: "failed"; failure: Failure }> {
    return new Promise((resolve, reject) => {
      const child = runTool(ffmpeg, ffmpegArgs(inputs, req.headers, req.userAgent, container, part, cookieAllowed));
      const tail: string[] = [];
      const progress = this.progressReporter(req.id);
      let size = 0;
      let buffered = "";
      const onAbort = () => killTree(child);
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) onAbort();
      child.stderr?.setEncoding("utf8");
      let errBuffer = "";
      child.stderr?.on("data", (chunk: string) => {
        errBuffer += chunk;
        const lines = errBuffer.split(/\r?\n/);
        errBuffer = lines.pop() ?? "";
        for (const line of lines) {
          tail.push(line);
          if (tail.length > 12) tail.shift();
        }
      });
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => {
        buffered += chunk;
        const lines = buffered.split(/\r?\n/);
        buffered = lines.pop() ?? "";
        for (const line of lines) {
          const m = /^total_size=(\d+)/.exec(line);
          if (m) {
            size = Number(m[1]);
            progress(size, null);
          }
        }
      });
      child.once("error", (e) => {
        signal.removeEventListener("abort", onAbort);
        resolve({ kind: "failed", failure: Failure.toolFailed("ffmpeg", e.message) });
      });
      child.once("close", (code) => {
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) return reject(new Aborted());
        if (errBuffer.trim() !== "") tail.push(errBuffer);
        if (code === 0) {
          let onDisk = size;
          try {
            onDisk = fs.statSync(part).size;
          } catch {
            void 0;
          }
          if (onDisk === 0) return resolve({ kind: "failed", failure: Failure.toolFailed("ffmpeg", "wrote nothing") });
          progress(onDisk, onDisk, true);
          return resolve({ kind: "done", bytes: onDisk });
        }
        if (needsAnotherContainer(tail)) return resolve({ kind: "wrongContainer" });
        resolve({ kind: "failed", failure: failureFromFfmpeg(tail) });
      });
    });
  }

  private async ytdlpTier(req: JobRequest, pageUrl: string, signal: AbortSignal): Promise<Done> {
    requireHttp(pageUrl);
    const ytdlp = await this.tool(req.id, "ytdlp");
    await this.deps.tools.refreshYtDlpIfStale(ytdlp);
    const ffmpeg = await this.tool(req.id, "ffmpeg").catch(() => null);

    const dir = path.dirname(req.dest);
    const work = path.join(dir, `.drift-${req.id}`);
    try {
      fs.mkdirSync(work, { recursive: true });
    } catch (e) {
      throw Failure.disk((e as Error).message);
    }

    const cookieText = netscapeCookieFile(req.pageCookie, pageUrl, Math.floor(Date.now() / 1000) + 86_400);
    let cookieFile: string | null = null;
    const args = [
      "--ignore-config",
      "--no-playlist", "--no-warnings", "--no-colors", "--no-mtime", "--windows-filenames", "--newline", "--progress",
      "--progress-template", "download:DRIFT %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s",
      "--print", "after_move:DRIFTFILE %(filepath)s",
      "--merge-output-format", "mp4",
      "--user-agent", req.userAgent,
      "--referer", pageUrl,
      "-o", `${work.replace(/%/g, "%%")}${path.sep}%(title).120B.%(ext)s`,
    ];
    if (ffmpeg) args.push("--ffmpeg-location", path.dirname(ffmpeg));
    if (cookieText) {
      const file = path.join(this.deps.tools.dir, `cookies-${req.id}.txt`);
      try {
        fs.mkdirSync(this.deps.tools.dir, { recursive: true });
        fs.writeFileSync(file, cookieText, { mode: 0o600 });
        cookieFile = file;
        args.push("--cookies", file);
      } catch {
        void 0;
      }
    }
    args.push("--", pageUrl);

    const cleanWork = () => fs.rmSync(work, { recursive: true, force: true });
    try {
      const result = await new Promise<{ produced: string | null; code: number | null; error: string }>((resolve, reject) => {
        const child = runTool(ytdlp, args, work);
        const progress = this.progressReporter(req.id);
        let produced: string | null = null;
        let error = "";
        const onAbort = () => killTree(child);
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
        let out = "";
        let err = "";
        child.stdout?.setEncoding("utf8");
        child.stdout?.on("data", (chunk: string) => {
          out += chunk;
          const lines = out.split(/\r?\n/);
          out = lines.pop() ?? "";
          for (const line of lines) {
            const p = parseYtdlpProgress(line);
            if (p) progress(p[0], p[1]);
            else if (line.startsWith("DRIFTFILE ")) produced = line.slice(10).trim();
          }
        });
        child.stderr?.setEncoding("utf8");
        child.stderr?.on("data", (chunk: string) => {
          err += chunk;
          const lines = err.split(/\r?\n/);
          err = lines.pop() ?? "";
          for (const line of lines) if (line.startsWith("ERROR:")) error = line.slice(6).trim();
        });
        child.once("error", (e) => {
          signal.removeEventListener("abort", onAbort);
          reject(Failure.toolFailed("ytdlp", e.message));
        });
        child.once("close", (code) => {
          signal.removeEventListener("abort", onAbort);
          if (signal.aborted) return reject(new Aborted());
          if (err.startsWith("ERROR:")) error = err.slice(6).trim();
          resolve({ produced, code, error });
        });
      });
      if (result.code !== 0) throw failureFromYtdlp(result.error);

      const produced = (result.produced && isFile(result.produced) ? result.produced : null) ?? largestFileIn(work);
      if (!produced) throw Failure.noStream("yt-dlp finished without a file");
      const bytes = fs.statSync(produced).size;
      const name = path.basename(produced);
      const safeName = RESERVED_NAMES.has(name.split(".")[0].toLowerCase()) ? `_${name}` : name;
      const dest = uniqueDownloadPath(dir, safeName, this.reservedPaths(req.id));
      fs.rmSync(partPath(req.dest), { force: true });
      this.deps.store.renameTarget(req.id, dest, path.basename(dest));
      return { part: produced, dest, bytes, cleanup: work };
    } catch (e) {
      cleanWork();
      throw e;
    } finally {
      if (cookieFile) fs.rmSync(cookieFile, { force: true });
    }
  }
}

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

export { Aborted };
