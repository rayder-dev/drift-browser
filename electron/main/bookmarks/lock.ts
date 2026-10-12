import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import path from "node:path";
import { argon2id } from "hash-wasm";
import { readJson, writeAtomic } from "../storage/atomicFile";

// Port of src-tauri/src/bookmarks/lock.rs: the password in front of hidden bookmarks.
// Same file (hidden_lock.json) and same hashes, so a lock set in the old build still opens.
// Argon2id comes from hash-wasm because Electron's Node has no argon2 of its own.

type Kdf = "sha256-iter" | "argon2id";

interface LockData {
  salt: string | null;
  hash: string | null;
  kdf: Kdf;
}

/** The original scheme: SHA-256 chained this many times. Old files still use it until the next unlock. */
const LEGACY_ITERATIONS = 200_000;
const SALT_LEN = 16;
/** Argon2id cost: 64 MiB, 3 passes, 1 lane, 32-byte tag. */
const M_COST_KIB = 64 * 1024;
const T_COST = 3;
const P_COST = 1;
/** Wrong passwords cost nothing for this many tries, then the wait doubles up to the cap. */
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
  /** Unlock attempts run one at a time, so a burst of guesses cannot skip the waiting. */
  private gate: Promise<unknown> = Promise.resolve();
  private readonly file: string;

  constructor(dataDir: string, fileName = "hidden_lock.json") {
    this.file = path.join(dataDir, fileName);
    const raw = readJson<Partial<LockData>>(this.file);
    this.data = {
      salt: typeof raw?.salt === "string" ? raw.salt : null,
      hash: typeof raw?.hash === "string" ? raw.hash : null,
      kdf: raw?.kdf === "argon2id" ? "argon2id" : "sha256-iter",
    };
  }

  isSet(): boolean {
    return this.data.salt !== null && this.data.hash !== null;
  }

  /** True when there is no password, or it has been entered this session. */
  isOpen(): boolean {
    return !this.isSet() || this.unlocked;
  }

  unlock(password: string): Promise<boolean> {
    const run = this.gate.then(() => this.tryUnlock(password));
    this.gate = run.catch(() => undefined);
    return run;
  }

  private async tryUnlock(password: string): Promise<boolean> {
    await this.waitOutBackoff();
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
    this.unlocked = true;
    // The password is in hand: move an old hash to Argon2id.
    if (kdf !== "argon2id") await this.store(password);
    return true;
  }

  private async waitOutBackoff(): Promise<void> {
    if (this.failedAttempts < FREE_ATTEMPTS) return;
    const steps = Math.min(this.failedAttempts - FREE_ATTEMPTS, 16);
    await sleep(Math.min(250 * 2 ** steps, MAX_BACKOFF_MS));
  }

  /** Locks it again until the password is entered. */
  lock(): void {
    this.unlocked = false;
  }

  /**
   * Sets, changes or (with an empty `next`) removes the password. Changing or removing one that
   * exists needs the current password.
   */
  async setPassword(current: string | undefined, next: string | undefined): Promise<void> {
    if (this.isSet() && !(await this.verifyWithoutOpening(current ?? ""))) throw new Error("That isn't the current password.");
    if (next) await this.store(next);
    else this.clear();
    this.unlocked = true;
  }

  /** Drops the password without asking for it (the "reset" that also deletes the hidden items). */
  forget(): void {
    this.clear();
    this.unlocked = true;
  }

  private async store(password: string): Promise<void> {
    const salt = randomBytes(SALT_LEN);
    const hash = await derive("argon2id", salt, password);
    this.data = { salt: salt.toString("hex"), hash: hash.toString("hex"), kdf: "argon2id" };
    writeAtomic(this.file, JSON.stringify(this.data, null, 2));
  }

  private clear(): void {
    this.data = { salt: null, hash: null, kdf: "sha256-iter" };
    writeAtomic(this.file, JSON.stringify(this.data, null, 2));
  }

  private async verifyWithoutOpening(password: string): Promise<boolean> {
    const { salt, hash, kdf } = this.data;
    if (salt === null || hash === null) return true;
    const s = fromHex(salt);
    const expected = fromHex(hash);
    return !!s && !!expected && constantTimeEq(await derive(kdf, s, password), expected);
  }
}
