import { chacha20poly1305 } from "@noble/ciphers/chacha";
import { randomBytes } from "node:crypto";
import { argon2id } from "hash-wasm";

// Electron's engine (BoringSSL) has no ChaCha20-Poly1305 in node:crypto, so the cipher is a small audited
// pure-JavaScript one; the bytes it produces are the standard ones (ciphertext, then the 16-byte tag).

// Port of src-tauri/src/backup/crypto.rs: the archive becomes a file only the password opens.
// Argon2id turns the password into a key (deliberately slow and memory-hungry: a stolen backup holds a
// whole browsing history); ChaCha20-Poly1305 encrypts and authenticates, with the header as associated
// data so weakening the stored cost in a stolen file breaks the tag. The file:
//   magic "DRIFTBAK" (8) | version 1 | kdf 1 (Argon2id) | m_cost u32 | t_cost u32 | p_cost u32 | salt 16 | nonce 12 | body
// where body is ChaCha20-Poly1305(gzip(archive)) with the 16-byte tag at the end. The Argon2 parameters
// travel in the file so raising them later does not orphan older backups.

const MAGIC = Buffer.from("DRIFTBAK");
const VERSION = 1;
const KDF_ARGON2ID = 1;
const SALT_LEN = 16;
const NONCE_LEN = 12;
const TAG_LEN = 16;
const HEADER_LEN = 8 + 1 + 1 + 4 + 4 + 4 + SALT_LEN + NONCE_LEN;

/** Cost written into new backups: 64 MiB, three passes, one lane. Reading uses whatever the file says. */
const M_COST_KIB = 64 * 1024;
const T_COST = 3;
const P_COST = 1;

/** A password shorter than this is not worth the ceremony around it. */
export const MIN_PASSWORD_LEN = 8;

async function derive(password: string, salt: Buffer, m: number, t: number, p: number): Promise<Buffer> {
  // The cost comes from the file, and a sync folder is written to by others: a header asking for a
  // gigabyte and ten passes would make every sync cycle spend that on one file.
  if (m < 8 * 1024 || m > 256 * 1024 || t < 1 || t > 6 || p < 1 || p > 4) throw new Error("That backup asks for settings this version won’t run.");
  const key = await argon2id({ password, salt, iterations: t, parallelism: p, memorySize: m, hashLength: 32, outputType: "binary" });
  return Buffer.from(key);
}

/** Encrypts `plaintext` under `password`, producing the whole file. */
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

/**
 * Opens a file written by `seal`. A wrong password and a tampered file are indistinguishable to the
 * cipher, so the message covers both rather than claiming to know which.
 */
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
