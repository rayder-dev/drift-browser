import fs from "node:fs";
import path from "node:path";

let tmpCounter = 0;

export function writeAtomic(file: string, contents: string | Buffer): void {
  if (frozen) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${tmpCounter++}.tmp`);
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeFileSync(fd, contents);
    fs.fsyncSync(fd);
  } catch (e) {
    try {
      fs.closeSync(fd);
    } catch {
      void 0;
    }
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  fs.closeSync(fd);
  const RENAME_TRIES = 5;
  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      const busy = code === "EPERM" || code === "EBUSY" || code === "EACCES";
      if (!busy || attempt >= RENAME_TRIES) {
        fs.rmSync(tmp, { force: true });
        throw e;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * attempt);
    }
  }
}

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
      void 0;
    }
    return undefined;
  }
}

const pending = new Map<string, { value: unknown; timer: NodeJS.Timeout }>();
const RETRY_MS = 3000;

export function writeJsonDeferred(file: string, value: unknown, delayMs = 250): void {
  if (frozen) return;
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
    if (!pending.has(file)) {
      const timer = setTimeout(() => flushOne(file), RETRY_MS);
      timer.unref();
      pending.set(file, { value: p.value, timer });
    }
  }
}

export function cancelDeferred(file: string): void {
  const p = pending.get(file);
  if (!p) return;
  clearTimeout(p.timer);
  pending.delete(file);
}

let frozen = false;

export function freezeDeferred(): void {
  frozen = true;
  for (const p of pending.values()) clearTimeout(p.timer);
  pending.clear();
}

export function flushAll(): void {
  for (const file of [...pending.keys()]) flushOne(file);
}
