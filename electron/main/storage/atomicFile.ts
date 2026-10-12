import fs from "node:fs";
import path from "node:path";

// Port of src-tauri/src/atomic_file.rs. Every persisted store goes through here so a crash,
// a force-quit or a power cut can never leave a half-written file behind.

let tmpCounter = 0;

/** Writes `contents` into a sibling temp file, fsyncs it, then renames it over `file`. */
export function writeAtomic(file: string, contents: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${tmpCounter++}.tmp`);
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeFileSync(fd, contents);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/**
 * Reads a JSON store. A missing file gives `undefined`. A file that exists but cannot be
 * parsed is moved aside (`<name>.corrupt-<time>`) instead of being treated as empty, so a
 * bad write never silently becomes "the user has no bookmarks".
 * A leading byte-order mark is stripped first: it is not part of the JSON and made every
 * store look corrupt before.
 */
export function readJson<T = unknown>(file: string): T | undefined {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
  if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
  if (raw.trim() === "") return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    try {
      fs.renameSync(file, `${file}.corrupt-${Date.now()}`);
    } catch {
      /* leave it where it is */
    }
    return undefined;
  }
}

const pending = new Map<string, { value: unknown; timer: NodeJS.Timeout }>();

/**
 * Coalescing writer: a burst of saves to one file (a slider dragged in Settings) becomes one
 * disk write of the newest value after `delayMs`. `flushAll` runs on quit.
 */
export function writeJsonDeferred(file: string, value: unknown, delayMs = 250): void {
  const existing = pending.get(file);
  if (existing) clearTimeout(existing.timer);
  const timer = setTimeout(() => flushOne(file), delayMs);
  timer.unref();
  pending.set(file, { value, timer });
}

function flushOne(file: string): void {
  const p = pending.get(file);
  if (!p) return;
  clearTimeout(p.timer);
  pending.delete(file);
  try {
    writeAtomic(file, JSON.stringify(p.value, null, 2));
  } catch (e) {
    console.error(`could not save ${file}:`, e);
  }
}

/**
 * Drops a queued write for `file`. Call it before writing the file directly: the queued value
 * is older, and letting it land afterwards would bring back what the direct write removed.
 */
export function cancelDeferred(file: string): void {
  const p = pending.get(file);
  if (!p) return;
  clearTimeout(p.timer);
  pending.delete(file);
}

export function flushAll(): void {
  for (const file of [...pending.keys()]) flushOne(file);
}
