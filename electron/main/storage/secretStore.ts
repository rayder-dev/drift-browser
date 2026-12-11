import { safeStorage } from "electron";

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
