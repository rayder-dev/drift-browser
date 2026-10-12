// Port of src-tauri/src/backup/archive.rs: the container the backup's files travel in. A flat,
// length-prefixed list of (path, bytes), repeated to the end of the buffer:
//   u16 path length (big-endian), path (UTF-8, '/' separated, relative), u32 data length (big-endian), data.
// Every length is checked against what is left in the buffer before it is used, so a truncated file, or
// one that claims a four-gigabyte entry, is an error rather than an allocation.

/** The largest single file the archive carries, and the largest archive it reads. */
export const MAX_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 256 * 1024 * 1024;

export interface Entry {
  path: string;
  data: Buffer;
}

export function pack(entries: readonly Entry[]): Buffer {
  const parts: Buffer[] = [];
  for (const e of entries) {
    const path = Buffer.from(e.path, "utf8");
    if (path.length > 0xffff) throw new Error(`The name “${e.path}” is too long to store.`);
    if (e.data.length > MAX_FILE_BYTES) throw new Error(`“${e.path}” is too large to put in a backup.`);
    const head = Buffer.alloc(2);
    head.writeUInt16BE(path.length);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(e.data.length);
    parts.push(head, path, size, e.data);
  }
  return Buffer.concat(parts);
}

export function unpack(bytes: Buffer): Entry[] {
  if (bytes.length > MAX_TOTAL_BYTES) throw new Error("That backup is larger than this can read.");
  const entries: Entry[] = [];
  let at = 0;
  const need = (n: number) => {
    if (bytes.length - at < n) throw new Error("That backup file is incomplete.");
  };
  while (at < bytes.length) {
    need(2);
    const pathLen = bytes.readUInt16BE(at);
    at += 2;
    need(pathLen);
    const pathBytes = bytes.subarray(at, at + pathLen);
    at += pathLen;
    let path: string;
    try {
      path = new TextDecoder("utf-8", { fatal: true }).decode(pathBytes);
    } catch {
      throw new Error("That backup holds a name that isn’t text.");
    }
    need(4);
    const dataLen = bytes.readUInt32BE(at);
    at += 4;
    if (dataLen > MAX_FILE_BYTES) throw new Error(`“${path}” claims to be larger than a backup can hold.`);
    need(dataLen);
    entries.push({ path, data: Buffer.from(bytes.subarray(at, at + dataLen)) });
    at += dataLen;
  }
  return entries;
}
