import { createHash, createPublicKey, verify } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const SIGNATURE_FILE = "drift-signature.json";

export const TRUSTED_KEYS = ["GkZsK/R/feWOD5AewLI/pqCDv2Pvt09R+h3uyhaJoMo="];

const PREFIX = "drift-plugin-signature-v1";
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export const sha256Hex = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

export function signedMessage(id: string, version: string, files: Record<string, string>): Buffer {
  let text = `${PREFIX}\n${id}\n${version}\n`;
  for (const name of Object.keys(files).sort()) text += `${name} ${files[name]}\n`;
  return Buffer.from(text, "utf8");
}

function isTrusted(message: Buffer, signature: Buffer, keys: string[]): boolean {
  return keys.some((key) => {
    const raw = Buffer.from(key, "base64");
    if (raw.length !== 32) return false;
    try {
      const publicKey = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: "der", type: "spki" });
      return verify(null, message, publicKey, signature);
    } catch {
      return false;
    }
  });
}

export function verifyDir(dir: string, trustedKeys: string[] = TRUSTED_KEYS): void {
  let signed: { version?: unknown; files?: unknown; signature?: unknown };
  try {
    signed = JSON.parse(fs.readFileSync(path.join(dir, SIGNATURE_FILE), "utf8").replace(/^\uFEFF/, ""));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new Error("this release is not signed by its author");
    throw new Error("the release's signature file is damaged");
  }
  if (signed.version !== 1) throw new Error("the release is signed in a format this browser does not know");
  if (typeof signed.signature !== "string" || typeof signed.files !== "object" || signed.files === null) {
    throw new Error("the release's signature file is damaged");
  }
  const claimed = signed.files as Record<string, string>;

  const found: Record<string, string> = {};
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === SIGNATURE_FILE || !entry.isFile()) continue;
    found[entry.name] = sha256Hex(fs.readFileSync(path.join(dir, entry.name)));
  }
  const a = Object.keys(found).sort();
  const b = Object.keys(claimed).sort();
  if (a.length !== b.length || a.some((name, i) => name !== b[i] || found[name] !== claimed[name])) {
    throw new Error("the release's files are not the ones its author signed");
  }

  let manifest: { id?: unknown; version?: unknown };
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(dir, "plugin.json"), "utf8").replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("the release has no readable plugin.json");
  }
  const id = typeof manifest.id === "string" ? manifest.id : "";
  const version = typeof manifest.version === "string" ? manifest.version : "";
  const signature = Buffer.from(signed.signature.trim(), "base64");
  if (signature.length !== 64) throw new Error("the release's signature is damaged");
  if (!isTrusted(signedMessage(id, version, claimed), signature, trustedKeys)) {
    throw new Error("the release's signature is not one this browser trusts");
  }
}
