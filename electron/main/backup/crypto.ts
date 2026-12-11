import { chacha20poly1305 } from "@noble/ciphers/chacha";
import { randomBytes } from "node:crypto";
import { argon2id } from "hash-wasm";

const MAGIC = Buffer.from("DRIFTBAK");
const VERSION = 1;
const KDF_ARGON2ID = 1;
const SALT_LEN = 16;
const NONCE_LEN = 12;
const TAG_LEN = 16;
const HEADER_LEN = 8 + 1 + 1 + 4 + 4 + 4 + SALT_LEN + NONCE_LEN;

const M_COST_KIB = 64 * 1024;
const T_COST = 3;
const P_COST = 1;

export const MIN_PASSWORD_LEN = 8;

async function derive(password: string, salt: Buffer, m: number, t: number, p: number): Promise<Buffer> {
  if (m < 8 * 1024 || m > 256 * 1024 || t < 1 || t > 6 || p < 1 || p > 4) throw new Error("That backup asks for settings this version won’t run.");
  const key = await argon2id({ password, salt, iterations: t, parallelism: p, memorySize: m, hashLength: 32, outputType: "binary" });
  return Buffer.from(key);
}

export async function seal(password: string, plaintext: Buffer): Promise<Buffer> {
  if (Array.from(password).length < MIN_PASSWORD_LEN) {
    throw new Error(`Use a password of at least ${MIN_PASSWORD_LEN} characters – it is the only thing protecting this file.`);
  }
  const salt = randomBytes(SALT_LEN);
  const nonce = randomBytes(NONCE_LEN);
  const numbers = Buffer.alloc(12);
  numbers.writeUInt32BE(M_COST_KIB, 0);
  numbers.writeUInt32BE(T_COST, 4);
  numbers.writeUInt32BE(P_COST, 8);
  const header = Buffer.concat([MAGIC, Buffer.from([VERSION, KDF_ARGON2ID]), numbers, salt, nonce]);

  const key = await derive(password, salt, M_COST_KIB, T_COST, P_COST);
  const body = chacha20poly1305(key, nonce, header).encrypt(plaintext);
  return Buffer.concat([header, body]);
}

export async function open(password: string, file: Buffer): Promise<Buffer> {
  if (file.length < HEADER_LEN + TAG_LEN || !file.subarray(0, 8).equals(MAGIC)) throw new Error("That isn’t a Drift backup file.");
  const version = file[8];
  if (version !== VERSION) throw new Error(`That backup was written by a newer version of Drift (format ${version}).`);
  if (file[9] !== KDF_ARGON2ID) throw new Error("That backup uses a key method this version doesn’t know.");
  const [m, t, p] = [file.readUInt32BE(10), file.readUInt32BE(14), file.readUInt32BE(18)];
  const salt = file.subarray(22, 22 + SALT_LEN);
  const nonce = file.subarray(22 + SALT_LEN, HEADER_LEN);
  const header = file.subarray(0, HEADER_LEN);
  const body = file.subarray(HEADER_LEN);

  const key = await derive(password, Buffer.from(salt), m, t, p);
  try {
    return Buffer.from(chacha20poly1305(key, nonce, header).decrypt(body));
  } catch {
    throw new Error("Couldn’t open that backup – either the password is wrong or the file has been damaged.");
  }
}
