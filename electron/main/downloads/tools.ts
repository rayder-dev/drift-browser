import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readZip } from "../plugins/zip";
import { Failure } from "./failure";

export type Tool = "ffmpeg" | "ytdlp";

const WINDOWS = process.platform === "win32";

export const toolExe = (tool: Tool): string => (tool === "ffmpeg" ? (WINDOWS ? "ffmpeg.exe" : "ffmpeg") : WINDOWS ? "yt-dlp.exe" : "yt-dlp");

export const fetchingNote = (tool: Tool): string => (tool === "ffmpeg" ? "fetching-ffmpeg" : "fetching-ytdlp");

const YTDLP_BASE = "https://github.com/yt-dlp/yt-dlp/releases/latest/download";
const YTDLP_SUMS_URL = `${YTDLP_BASE}/SHA2-256SUMS`;
const FFMPEG_BASE = "https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest";
const FFMPEG_ZIP_NAME = "ffmpeg-master-latest-win64-gpl.zip";
const FFMPEG_SUMS_URL = `${FFMPEG_BASE}/checksums.sha256`;
const YTDLP_MAX_AGE_MS = 7 * 24 * 3600 * 1000;

function ytdlpAsset(): string {
  if (WINDOWS) return "yt-dlp.exe";
  return process.platform === "darwin" ? "yt-dlp_macos" : "yt-dlp_linux";
}

export function expectedHash(sums: string, file: string): string | null {
  for (const line of sums.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 2) continue;
    const hash = parts[0];
    const name = parts[1].replace(/^\*/, "");
    if (/^[0-9a-fA-F]{64}$/.test(hash) && name === file) return hash.toLowerCase();
  }
  return null;
}

export function runTool(program: string, args: string[], cwd?: string): ChildProcess {
  return spawn(program, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, cwd });
}

export class Tools {
  private provisioning: Promise<unknown> = Promise.resolve();

  constructor(readonly dir: string) {}

  find(tool: Tool): string | null {
    const exe = toolExe(tool);
    const own = path.dirname(process.execPath);
    const candidates = [path.join(this.dir, exe), path.join(own, exe), path.join(own, "tools", exe)];
    for (const dir of (process.env.PATH ?? "").split(path.delimiter)) if (dir) candidates.push(path.join(dir, exe));
    return candidates.find((c) => isFile(c)) ?? null;
  }

  async ensure(tool: Tool, onFetch: () => void): Promise<string> {
    const found = this.find(tool);
    if (found) return found;
    const turn = this.provisioning.catch(() => undefined).then(async () => {
      const again = this.find(tool);
      if (again) return again;
      if (tool === "ffmpeg" && !WINDOWS) {
        throw Failure.toolMissing("ffmpeg", "not installed; install ffmpeg with your system's package manager");
      }
      onFetch();
      try {
        return await this.provision(tool);
      } catch (e) {
        throw Failure.toolMissing(tool, (e as Error).message);
      }
    });
    this.provisioning = turn;
    return turn;
  }

  private async provision(tool: Tool): Promise<string> {
    fs.mkdirSync(this.dir, { recursive: true });
    const target = path.join(this.dir, toolExe(tool));
    const [url, sumsUrl, sumsName] =
      tool === "ytdlp" ? [`${YTDLP_BASE}/${ytdlpAsset()}`, YTDLP_SUMS_URL, ytdlpAsset()] : [`${FFMPEG_BASE}/${FFMPEG_ZIP_NAME}`, FFMPEG_SUMS_URL, FFMPEG_ZIP_NAME];
    const sums = await fetchText(sumsUrl);
    const expected = expectedHash(sums, sumsName);
    if (!expected) throw new Error(`no checksum for ${sumsName} in the release`);

    const part = path.join(this.dir, `${sumsName}.part`);
    try {
      const actual = await fetchToFile(url, part);
      if (actual !== expected) throw new Error(`checksum mismatch for ${sumsName}; the download was discarded`);
      if (tool === "ytdlp") {
        fs.renameSync(part, target);
        if (!WINDOWS) fs.chmodSync(target, 0o755);
      } else {
        extractFfmpeg(part, target);
      }
    } finally {
      fs.rmSync(part, { force: true });
    }
    console.info(`fetched ${toolExe(tool)} into ${this.dir}`);
    return target;
  }

  private refreshing: Promise<void> | null = null;

  refreshYtDlpIfStale(program: string): Promise<void> {
    this.refreshing ??= this.refreshYtDlp(program).finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async refreshYtDlp(program: string): Promise<void> {
    if (path.dirname(program) !== this.dir) return;
    let age: number;
    try {
      age = Date.now() - fs.statSync(program).mtimeMs;
    } catch {
      return;
    }
    if (age <= YTDLP_MAX_AGE_MS) return;
    const child = runTool(program, ["-U"]);
    child.stdout?.resume();
    child.stderr?.resume();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill();
        resolve();
      }, 90_000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      child.once("error", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    try {
      const now = new Date();
      fs.utimesSync(program, now, now);
    } catch {
      void 0;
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

async function get(url: string): Promise<Response> {
  if (!url.startsWith("https://")) throw new Error("only https addresses are fetched");
  const response = await fetch(url, { headers: { "User-Agent": "drift-browser-tool-fetch" }, redirect: "follow", signal: AbortSignal.timeout(20 * 60 * 1000) });
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return response;
}

async function fetchText(url: string): Promise<string> {
  return (await get(url)).text();
}

async function fetchToFile(url: string, dest: string): Promise<string> {
  const response = await get(url);
  if (!response.body) throw new Error(`${url}: no body`);
  const hash = createHash("sha256");
  const out = fs.createWriteStream(dest);
  let failure: Error | null = null;
  out.on("error", (e) => {
    failure = e;
  });
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      if (failure) throw failure;
      hash.update(chunk);
      if (!out.write(chunk)) {
        await new Promise<void>((resolve) => {
          out.once("drain", resolve);
          out.once("error", () => resolve());
        });
      }
    }
  } finally {
    await new Promise<void>((resolve) => (out.destroyed ? resolve() : out.end(() => resolve())));
  }
  if (failure) throw failure;
  return hash.digest("hex");
}

function extractFfmpeg(zipFile: string, out: string): void {
  const [entry] = readZip(fs.readFileSync(zipFile), {
    maxEntries: 5000,
    maxFileBytes: 600 * 1024 * 1024,
    wanted: (name) => name.replaceAll("\\", "/").endsWith("/bin/ffmpeg.exe"),
  });
  if (!entry) throw new Error("ffmpeg.exe was not in the archive");
  const partial = `${out}.part`;
  fs.writeFileSync(partial, entry.data);
  fs.renameSync(partial, out);
}
