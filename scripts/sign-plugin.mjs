#!/usr/bin/env node

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const SIGNATURE_FILE = "drift-signature.json";
const PREFIX = "drift-plugin-signature-v1";
const DEFAULT_KEY = join(homedir(), ".drift-signing", "private-key.pem");
const PLAIN_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

function die(message) {
  console.error(message);
  process.exit(1);
}

function publicKeyBase64(privatePem) {
  const der = createPublicKey(createPrivateKey(privatePem)).export({ type: "spki", format: "der" });
  return der.subarray(der.length - 32).toString("base64");
}

function messageFor(id, version, files) {
  const lines = Object.keys(files)
    .sort()
    .map((name) => `${name} ${files[name]}\n`);
  return Buffer.from(`${PREFIX}\n${id}\n${version}\n${lines.join("")}`, "utf8");
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function rootFiles(dir, fromDisk) {
  const files = new Map();
  if (fromDisk) {
    for (const name of readdirSync(dir)) {
      if (statSync(join(dir, name)).isFile()) files.set(name, readFileSync(join(dir, name)));
    }
  } else {
    const git = (...args) => execFileSync("git", ["-C", dir, ...args], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 30 });
    const dirty = git("status", "--porcelain", "--untracked-files=no").toString().trim();
    if (dirty) die(`There are uncommitted changes. Commit them first, the release is what is committed:\n${dirty}`);
    for (const name of git("ls-files", "-z").toString().split("\0")) {
      if (name && !name.includes("/")) files.set(name, git("show", `HEAD:./${name}`));
    }
  }
  files.delete(SIGNATURE_FILE);
  return files;
}

const [command, ...rest] = process.argv.slice(2);

if (command === "keygen") {
  const path = rest[0] ?? DEFAULT_KEY;
  if (existsSync(path)) die(`${path} already exists; not overwriting a signing key.`);
  mkdirSync(dirname(path), { recursive: true });
  const { privateKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ type: "pkcs8", format: "pem" });
  writeFileSync(path, pem, { mode: 0o600 });
  console.log(`Private key written to ${path}. Keep it off GitHub, and back it up.`);
  console.log(`Public key: ${publicKeyBase64(pem)}`);
} else if (command === "public") {
  const path = rest[0] ?? DEFAULT_KEY;
  console.log(publicKeyBase64(readFileSync(path)));
} else if (command === "sign") {
  const keyIndex = rest.indexOf("--key");
  const keyPath = keyIndex >= 0 ? rest[keyIndex + 1] : DEFAULT_KEY;
  const dir = rest.find((arg, i) => !arg.startsWith("--") && (keyIndex < 0 || i !== keyIndex + 1));
  if (!dir) die("Usage: sign <extension folder> [--key key.pem] [--from-disk]");
  if (!keyPath || !existsSync(keyPath)) die(`No signing key at ${keyPath}. Make one with: keygen`);
  const files = rootFiles(dir, rest.includes("--from-disk"));
  if (!files.has("plugin.json")) die("There is no plugin.json at the root of that folder.");
  for (const name of files.keys()) {
    if (!PLAIN_NAME.test(name)) die(`"${name}" cannot be part of a release. Rename or remove it.`);
  }
  const manifest = JSON.parse(files.get("plugin.json").toString("utf8").replace(/^﻿/, ""));
  const hashes = Object.fromEntries([...files].map(([name, bytes]) => [name, sha256(bytes)]));
  const signature = sign(null, messageFor(manifest.id, manifest.version, hashes), createPrivateKey(readFileSync(keyPath)));
  const sorted = Object.fromEntries(Object.entries(hashes).sort(([a], [b]) => (a < b ? -1 : 1)));
  writeFileSync(
    join(dir, SIGNATURE_FILE),
    JSON.stringify({ version: 1, files: sorted, signature: signature.toString("base64") }, null, 2) + "\n",
  );
  console.log(`Signed ${manifest.id} ${manifest.version}: ${files.size} files -> ${SIGNATURE_FILE}`);
} else {
  die("Usage: keygen [key.pem] | public [key.pem] | sign <folder> [--key key.pem] [--from-disk]");
}
