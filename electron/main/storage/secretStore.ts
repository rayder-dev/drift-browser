import { safeStorage } from "electron";

// Port of src-tauri/src/secret_store.rs. A secret goes to disk sealed to this OS account
// (DPAPI on Windows, the keyring on Linux/macOS through Electron's safeStorage); the copy
// in memory stays plain. Anything that cannot be sealed is stored as it is, as before.

const PREFIX = "ss1:";

export function seal(plain: string): string {
  if (plain === "" || !safeStorage.isEncryptionAvailable()) return plain;
  return PREFIX + safeStorage.encryptString(plain).toString("base64");
}

export function open(stored: string): string {
  if (!stored.startsWith(PREFIX)) return stored;
  try {
    return safeStorage.decryptString(Buffer.from(stored.slice(PREFIX.length), "base64"));
  } catch {
    return "";
  }
}
