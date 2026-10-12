import fs from "node:fs";
import path from "node:path";
import { isPlainFileName } from "../lib/safeName";
import { sniffImage } from "../images/images";

// Port of src-tauri/src/themes.rs: themes that come from outside the browser. A theme is a folder with a
// theme.json (colours, name, description), a scene.svg drawn behind the New Tab page and an optional
// picture for the card. It is somebody else's file, so nothing in it is trusted to be what it says: the
// manifest is checked field by field, file names must be plain names, the scene is refused if it asks
// for script or the network, and every size and the number of themes are capped.
// Installed themes live in <profile>/themes/<id>/; the list is whatever valid themes are in that folder.

/** A scene is a drawing, not a video. */
export const MAX_SCENE_BYTES = 3 * 1024 * 1024;
/** The preview picture is only ever a card thumbnail. */
export const MAX_PREVIEW_BYTES = 8 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_INSTALLED = 40;

export interface Localized {
  en: string;
  ru: string;
}
export interface ThemeManifest {
  format: number;
  id: string;
  name: Localized;
  description: Localized;
  /** What the engine's own controls are drawn in. */
  mode: "dark" | "light";
  palette: { panel: string; text: string; accent: string };
  accentByTime: { from: string; to: string; accent: string }[];
  /** What moves in the scene, for the card. */
  motion: Localized[];
  scene?: string | null;
  wallpaper?: string | null;
}

const isHex = (c: unknown): c is string => typeof c === "string" && /^#[0-9a-fA-F]{6}$/.test(c);
const isClock = (t: unknown): t is string => typeof t === "string" && /^\d\d:\d\d$/.test(t) && Number(t.slice(0, 2)) < 24 && Number(t.slice(3)) < 60;
export const isThemeId = (id: string): boolean => /^[a-z0-9][a-z0-9-]{0,39}$/.test(id);
// eslint-disable-next-line no-control-regex
const textOk = (t: unknown, max: number): t is string => typeof t === "string" && t.trim() !== "" && Array.from(t).length <= max && !/[\u0000-\u001f\u007f-\u009f]/.test(t);

/** Reads a parsed theme.json into a manifest, or throws with the reason in words the person can read. */
export function parseManifest(raw: unknown): ThemeManifest {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("theme.json is not valid: expected an object");
  const o = raw as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  if (o.format !== 1) throw new Error("This theme is written for a different version of the theme format.");
  if (typeof o.id !== "string" || !isThemeId(o.id)) throw new Error("A theme's id may only hold lowercase letters, digits and dashes.");
  for (const [what, value, max] of [
    ["name", o.name?.en, 60],
    ["name", o.name?.ru, 60],
    ["description", o.description?.en, 300],
    ["description", o.description?.ru, 300],
  ] as const) {
    if (!textOk(value, max)) throw new Error(`The theme's ${what} is empty, too long or has control characters.`);
  }
  if (o.mode !== "dark" && o.mode !== "light") throw new Error('A theme\'s mode must be "dark" or "light".');
  for (const color of [o.palette?.panel, o.palette?.text, o.palette?.accent]) {
    if (!isHex(color)) throw new Error(`"${String(color)}" is not a colour written as #rrggbb.`);
  }
  const accentByTime = o.accentByTime ?? [];
  if (!Array.isArray(accentByTime) || accentByTime.length > 8) throw new Error("A theme may change its accent at most eight times a day.");
  for (const w of accentByTime) {
    if (!isClock(w?.from) || !isClock(w?.to) || !isHex(w?.accent)) throw new Error("An accent window needs times as HH:MM and a colour as #rrggbb.");
  }
  const motion = o.motion ?? [];
  if (!Array.isArray(motion) || motion.length > 12 || motion.some((m) => !textOk(m?.en, 80) || !textOk(m?.ru, 80))) {
    throw new Error("The list of what moves is too long or has an unusable line.");
  }
  for (const file of [o.scene, o.wallpaper]) {
    if (file !== undefined && file !== null && (typeof file !== "string" || !isPlainFileName(file))) throw new Error(`"${String(file)}" is not a plain file name.`);
  }
  return {
    format: 1,
    id: o.id,
    name: { en: o.name.en, ru: o.name.ru },
    description: { en: o.description.en, ru: o.description.ru },
    mode: o.mode,
    palette: { panel: o.palette.panel, text: o.palette.text, accent: o.palette.accent },
    accentByTime: accentByTime.map((w: { from: string; to: string; accent: string }) => ({ from: w.from, to: w.to, accent: w.accent })),
    motion: motion.map((m: Localized) => ({ en: m.en, ru: m.ru })),
    scene: o.scene ?? null,
    wallpaper: o.wallpaper ?? null,
  };
}

const FORBIDDEN = [
  "<script", "<foreignobject", "<iframe", "<embed", "<object", "<!entity", "javascript:", "@import",
  'href="http', "href='http", 'href="//', "href='//", 'href="file', "href='file",
  "url(http", 'url("http', "url('http", "url(//", "url(file",
];

/** Whether an SVG may be installed: no script, no foreign content, nothing that reaches the network or the disk. */
export function svgIsSafe(text: string): boolean {
  const lower = text.toLowerCase();
  if (!lower.includes("<svg")) return false;
  // An event handler is an attribute: "on…=" after whitespace or a quote.
  const handler = /(?:^|[\s"'])on[a-z]+\s*=/.test(lower);
  return !handler && !FORBIDDEN.some((bad) => lower.includes(bad));
}

function readCapped(file: string, max: number): Buffer {
  let size: number;
  try {
    size = fs.statSync(file).size;
  } catch (e) {
    throw new Error(`Couldn’t read ${file}: ${(e as Error).message}`);
  }
  if (size > max) throw new Error(`${path.basename(file)} is ${Math.floor(size / 1024)} KB; a theme file may be at most ${Math.floor(max / 1024)} KB.`);
  return fs.readFileSync(file);
}

const stripBom = (s: string) => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s);

function readManifestFile(dir: string): ThemeManifest {
  const text = readCapped(path.join(dir, "theme.json"), MAX_MANIFEST_BYTES).toString("utf8");
  return parseManifest(JSON.parse(stripBom(text)));
}

export const toDataUrl = (mime: string, bytes: Uint8Array): string => `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;

export class ThemesStore {
  private readonly dir: string;

  constructor(profileDir: string) {
    this.dir = path.join(profileDir, "themes");
  }

  private themeDir(id: string): string | null {
    return isThemeId(id) ? path.join(this.dir, id) : null;
  }

  /** Every installed theme that is still valid, by id; a folder edited into something invalid is skipped. */
  list(): ThemeManifest[] {
    let names: fs.Dirent[];
    try {
      names = fs.readdirSync(this.dir, { withFileTypes: true });
    } catch {
      return [];
    }
    const found: ThemeManifest[] = [];
    for (const e of names) {
      if (!e.isDirectory()) continue;
      try {
        const m = readManifestFile(path.join(this.dir, e.name));
        if (m.id === e.name) found.push(m);
      } catch {
        /* not a theme */
      }
    }
    return found.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  get(id: string): ThemeManifest | undefined {
    return this.list().find((m) => m.id === id);
  }

  /** Checks the folder `source` and copies its theme in, replacing an installed theme of the same id. */
  install(source: string): ThemeManifest {
    let manifest: ThemeManifest;
    try {
      manifest = readManifestFile(source);
    } catch (e) {
      if (!fs.existsSync(path.join(source, "theme.json"))) throw new Error("That folder has no theme.json.");
      throw e instanceof SyntaxError ? new Error(`theme.json is not valid: ${e.message}`) : e;
    }
    let scene: string | null = null;
    if (manifest.scene) {
      scene = readCapped(path.join(source, manifest.scene), MAX_SCENE_BYTES).toString("utf8");
      if (!svgIsSafe(scene)) throw new Error(`${manifest.scene} is not a plain picture: it has script, embedded pages or links to other places.`);
    }
    let preview: Buffer | null = null;
    if (manifest.wallpaper) {
      preview = readCapped(path.join(source, manifest.wallpaper), MAX_PREVIEW_BYTES);
      if (!sniffImage(preview)) throw new Error(`${manifest.wallpaper} is not a PNG, JPEG, GIF or WebP picture.`);
    }
    const target = this.themeDir(manifest.id);
    if (!target) throw new Error("That theme's id cannot be used.");
    if (!fs.existsSync(target) && this.list().length >= MAX_INSTALLED) throw new Error(`Only ${MAX_INSTALLED} themes can be installed; remove one first.`);

    // Built beside the target and moved into place: an interruption leaves the old theme or the new one, never half of each.
    const staging = path.join(this.dir, `.${manifest.id}.new`);
    fs.rmSync(staging, { recursive: true, force: true });
    fs.mkdirSync(staging, { recursive: true });
    try {
      fs.writeFileSync(path.join(staging, "theme.json"), JSON.stringify(manifest, null, 2));
      if (manifest.scene && scene !== null) fs.writeFileSync(path.join(staging, manifest.scene), scene);
      if (manifest.wallpaper && preview) fs.writeFileSync(path.join(staging, manifest.wallpaper), preview);
      fs.rmSync(target, { recursive: true, force: true });
      fs.renameSync(staging, target);
    } catch (e) {
      fs.rmSync(staging, { recursive: true, force: true });
      throw new Error(`Couldn’t save the theme: ${(e as Error).message}`);
    }
    return manifest;
  }

  remove(id: string): boolean {
    const dir = this.themeDir(id);
    if (!dir || !fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return false;
    try {
      fs.rmSync(dir, { recursive: true });
      return true;
    } catch {
      return false;
    }
  }

  /** The scene as a data URL, checked again on the way out: the file sits in a folder other programs can write to. */
  sceneDataUrl(id: string): string | null {
    const m = this.get(id);
    const dir = this.themeDir(id);
    if (!m?.scene || !dir) return null;
    try {
      const svg = readCapped(path.join(dir, m.scene), MAX_SCENE_BYTES).toString("utf8");
      return svgIsSafe(svg) ? toDataUrl("image/svg+xml", Buffer.from(svg)) : null;
    } catch {
      return null;
    }
  }

  /** The card's picture: the wallpaper if the theme has one, else the scene. */
  previewDataUrl(id: string): string | null {
    const m = this.get(id);
    const dir = this.themeDir(id);
    if (m?.wallpaper && dir) {
      try {
        const bytes = readCapped(path.join(dir, m.wallpaper), MAX_PREVIEW_BYTES);
        const mime = sniffImage(bytes);
        return mime ? toDataUrl(mime, bytes) : null;
      } catch {
        return null;
      }
    }
    return this.sceneDataUrl(id);
  }
}
