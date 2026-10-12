import fs from "node:fs";
import path from "node:path";

// Port of src-tauri/src/images.rs: pictures the person hands the browser (a profile avatar, the New Tab
// wallpaper). A copy is kept in the profile (a renamed or moved original must not blank the page) and
// handed back as a data URL. The stored file has a fixed name; its format is remembered in a `.type`
// sidecar and its framing in a `.pos` sidecar, exactly as the Rust build wrote them.

/** The largest picture taken: it crosses to a page as text, a third larger than the file. */
export const MAX_BYTES = 12 * 1024 * 1024;

/** Which part of a picture stays in view, as a percentage along each axis (CSS `object-position`). */
export interface Focus {
  x: number;
  y: number;
}
const CENTRE: Focus = { x: 50, y: 50 };

const clampFocus = (f: Focus): Focus => {
  const ok = (n: number) => (Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 50);
  return { x: ok(f.x), y: ok(f.y) };
};

/** What a file is from its leading bytes, not its name; the MIME type to label a data URL with. */
export function sniffImage(bytes: Uint8Array): string | null {
  const starts = (sig: number[]) => sig.every((b, i) => bytes[i] === b);
  const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts(ascii("GIF87a")) || starts(ascii("GIF89a"))) return "image/gif";
  if (bytes.length > 12 && starts(ascii("RIFF")) && ascii("WEBP").every((b, i) => bytes[8 + i] === b)) return "image/webp";
  return null;
}

const sidecar = (image: string, ext: string) => image.replace(/\.[^./\\]*$/, "") + "." + ext;

/** Where the picture that `store` displaced is kept, so `restore` can put it back. */
function previousOf(image: string): string {
  const ext = path.extname(image).slice(1) || "img";
  const stem = path.basename(image, path.extname(image));
  return path.join(path.dirname(image), `${stem}-previous.${ext}`);
}

const rm = (file: string) => fs.rmSync(file, { force: true, recursive: true });

/** Moves a picture and both its sidecars, leaving nothing of the source behind. */
function moveImage(from: string, to: string): void {
  for (const ext of ["type", "pos"]) {
    const [f, t] = [sidecar(from, ext), sidecar(to, ext)];
    rm(t);
    if (fs.existsSync(f)) fs.renameSync(f, t);
  }
  rm(to);
  if (fs.existsSync(from)) fs.renameSync(from, to);
}

/**
 * Copies a picked image into the profile at `destination`. Whatever was there is set aside rather than
 * overwritten so `restore` can undo this (cancelling the framing step means "I did not want this one").
 */
export function store(source: string, destination: string): void {
  let size: number;
  try {
    size = fs.statSync(source).size;
  } catch (e) {
    throw new Error(`Couldn’t read that file: ${(e as Error).message}`);
  }
  if (size > MAX_BYTES) throw new Error(`That image is ${Math.floor(size / 1_000_000)} MB. The limit is ${Math.floor(MAX_BYTES / 1_000_000)} MB.`);
  const bytes = fs.readFileSync(source);
  const mime = sniffImage(bytes);
  if (!mime) throw new Error("That doesn’t look like a picture. PNG, JPEG, GIF and WebP work.");

  fs.mkdirSync(path.dirname(destination), { recursive: true });
  moveImage(destination, previousOf(destination));
  try {
    fs.writeFileSync(destination, bytes);
    fs.writeFileSync(sidecar(destination, "type"), mime);
  } catch (e) {
    restore(destination);
    throw new Error(`Couldn’t save the image: ${(e as Error).message}`);
  }
  rm(sidecar(destination, "pos"));
}

/** Where the stored picture is framed; the centre when nothing, or something unreadable, says otherwise. */
export function focus(image: string): Focus {
  try {
    const [x, y] = fs.readFileSync(sidecar(image, "pos"), "utf8").trim().split(/\s+/).map(Number);
    if (x === undefined || y === undefined || Number.isNaN(x) || Number.isNaN(y)) return { ...CENTRE };
    return clampFocus({ x, y });
  } catch {
    return { ...CENTRE };
  }
}

export function setFocus(image: string, f: Focus): void {
  if (!fs.statSync(image, { throwIfNoEntry: false })?.isFile()) throw new Error("There is no picture to position.");
  const { x, y } = clampFocus(f);
  fs.writeFileSync(sidecar(image, "pos"), `${x} ${y}`);
}

/** The stored picture as a data URL, or null if there is none (or it is not a picture). */
export function asDataUrl(file: string): string | null {
  try {
    const bytes = fs.readFileSync(file);
    const mime = sniffImage(bytes);
    return mime ? `data:${mime};base64,${bytes.toString("base64")}` : null;
  } catch {
    return null;
  }
}

/** Puts back the picture the last `store` displaced, framing and all; with none, the answer is "no picture". */
export function restore(file: string): void {
  const previous = previousOf(file);
  if (fs.statSync(previous, { throwIfNoEntry: false })?.isFile()) moveImage(previous, file);
  else remove(file);
}

/** Removes a picture, its sidecars and the displaced copy: nothing can undo a removal. */
export function remove(file: string): void {
  const previous = previousOf(file);
  for (const f of [file, previous]) {
    rm(f);
    rm(sidecar(f, "type"));
    rm(sidecar(f, "pos"));
  }
}

export interface StoredImage extends Focus {
  url: string;
}

/** A stored picture as the page needs it: the bytes to draw and where to frame them, in one value. */
export function stored(file: string): StoredImage | null {
  const url = asDataUrl(file);
  return url ? { url, ...focus(file) } : null;
}

export const avatarPath = (profileDir: string): string => path.join(profileDir, "avatar.img");
export const wallpaperPath = (profileDir: string): string => path.join(profileDir, "wallpaper.img");
