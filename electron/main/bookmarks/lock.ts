import fs from "node:fs";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import path from "node:path";
import { argon2id } from "hash-wasm";
import { writeAtomic } from "../storage/atomicFile";

type Kdf = "sha256-iter" | "argon2id";

interface LockData {
  salt: string | null;
  hash: string | null;
  kdf: Kdf;
}

const LEGACY_ITERATIONS = 200_000;
const SALT_LEN = 16;
const M_COST_KIB = 64 * 1024;
const T_COST = 3;
const P_COST = 1;
const FREE_ATTEMPTS = 3;
const MAX_BACKOFF_MS = 8000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function derive(kdf: Kdf, salt: Buffer, password: string): Promise<Buffer> {
  if (kdf === "argon2id") {
    const out = await argon2id({
      password,
      salt,
      iterations: T_COST,
      parallelism: P_COST,
      memorySize: M_COST_KIB,
      hashLength: 32,
      outputType: "binary",
    });
    return Buffer.from(out);
  }
  let digest = createHash("sha256").update(salt).update(password, "utf8").digest();
  for (let i = 1; i < LEGACY_ITERATIONS; i++) digest = createHash("sha256").update(salt).update(digest).digest();
  return digest;
}

function fromHex(text: string): Buffer | null {
  return text.length % 2 === 0 && /^[0-9a-f]*$/i.test(text) ? Buffer.from(text, "hex") : null;
}

function constantTimeEq(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

export class HiddenLock {
  private data: LockData;
  private unlocked = false;
  private failedAttempts = 0;
  private gate: Promise<unknown> = Promise.resolve();
  private readonly file: string;
  private damaged = false;

  constructor(dataDir: string, fileName = "hidden_lock.json") {
    this.file = path.join(dataDir, fileName);
    let raw: Partial<LockData> | undefined;
    let unreadable = false;
    try {
      let text = fs.readFileSync(this.file, "utf8");
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      if (text.trim() === "") unreadable = true;
      else raw = JSON.parse(text) as Partial<LockData>;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") unreadable = true;
    }
    const half = raw !== undefined && raw !== null && typeof raw === "object" && (typeof raw.salt === "string") !== (typeof raw.hash === "string");
    this.damaged = unreadable || (raw !== undefined && (raw === null || typeof raw !== "object")) || half;
    this.data = {
      salt: typeof raw?.salt === "string" ? raw.salt : null,
      hash: typeof raw?.hash === "string" ? raw.hash : null,
      kdf: raw?.kdf === "argon2id" ? "argon2id" : "sha256-iter",
    };
  }

  isSet(): boolean {
    return this.damaged || (this.data.salt !== null && this.data.hash !== null);
  }

  isOpen(): boolean {
    return !this.isSet() || this.unlocked;
  }

  private serial<T>(job: () => Promise<T>): Promise<T> {
    const run = this.gate.then(job);
    this.gate = run.catch(() => undefined);
    return run;
  }

  private generation = 0;

  unlock(password: string): Promise<boolean> {
    return this.serial(() => this.tryUnlock(password));
  }

  private async tryUnlock(password: string): Promise<boolean> {
    const generation = this.generation;
    await this.waitOutBackoff();
    if (this.damaged) return false;
    const { salt, hash, kdf } = this.data;
    if (salt === null || hash === null) return true;
    const s = fromHex(salt);
    const expected = fromHex(hash);
    if (!s || !expected) return false;
    if (!constantTimeEq(await derive(kdf, s, password), expected)) {
      this.failedAttempts++;
      return false;
    }
    this.failedAttempts = 0;
    if (generation !== this.generation) return false;
    this.unlocked = true;
    if (kdf !== "argon2id") await this.store(password);
    return true;
  }

  private async waitOutBackoff(): Promise<void> {
    if (this.failedAttempts < FREE_ATTEMPTS) return;
    const steps = Math.min(this.failedAttempts - FREE_ATTEMPTS, 16);
    await sleep(Math.min(250 * 2 ** steps, MAX_BACKOFF_MS));
  }

  lock(): void {
    this.generation++;
    this.unlocked = false;
  }

  setPassword(current: string | undefined, next: string | undefined): Promise<void> {
    return this.serial(async () => {
      if (this.damaged) throw new Error("The password file is damaged. Use reset to start over.");
      if (this.isSet() && !(await this.verifyWithoutOpening(current ?? ""))) throw new Error("That isn't the current password.");
      if (next) await this.store(next);
      else this.clear();
      this.unlocked = true;
    });
  }

  forget(): void {
    this.clear();
    this.unlocked = true;
  }

  private async store(password: string): Promise<void> {
    const salt = randomBytes(SALT_LEN);
    const hash = await derive("argon2id", salt, password);
    this.data = { salt: salt.toString("hex"), hash: hash.toString("hex"), kdf: "argon2id" };
    this.damaged = false;
    writeAtomic(this.file, JSON.stringify(this.data, null, 2));
  }

  private clear(): void {
    this.data = { salt: null, hash: null, kdf: "sha256-iter" };
    this.damaged = false;
    writeAtomic(this.file, JSON.stringify(this.data, null, 2));
  }

  private async verifyWithoutOpening(password: string): Promise<boolean> {
    await this.waitOutBackoff();
    if (this.damaged) return false;
    const { salt, hash, kdf } = this.data;
    if (salt === null || hash === null) return true;
    const s = fromHex(salt);
    const expected = fromHex(hash);
    const right = !!s && !!expected && constantTimeEq(await derive(kdf, s, password), expected);
    if (right) this.failedAttempts = 0;
    else this.failedAttempts++;
    return right;
  }
}
