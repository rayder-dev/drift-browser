import type { BrowserEngine } from "../engine/BrowserEngine";
import * as images from "../images/images";
import { noArgs, record, str } from "../ipc/validate";
import { pickFile, pickFolder } from "../lib/dialogs";
import type { ProfilesStore } from "../profiles/profiles";
import type { ThemeManifest, ThemesStore } from "../themes/themes";

const UI = ["chrome", "overlay", "internal"] as const;
const IMAGE_FILTER = [{ name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp"] }];

/** The browser's current colours, for pages the browser draws inside a tab (set by the chrome on every theme change). */
export interface PagePalette {
  bgApp: string;
  bgPanel: string;
  text: string;
  textSecondary: string;
  border: string;
  accent: string;
  onAccent: string;
}
let palette: PagePalette | null = null;
export const reportedPalette = (): PagePalette | null => palette;

/**
 * Whether `value` is a plain colour and nothing else. These strings are written straight into a
 * <style> block, so anything that could close a declaration or a rule is refused outright.
 */
export function isPlainColour(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 80 && /^[A-Za-z0-9#(),. %/-]+$/.test(value);
}

const PALETTE_FIELDS: (keyof PagePalette)[] = ["bgApp", "bgPanel", "text", "textSecondary", "border", "accent", "onAccent"];

function parsePalette(raw: unknown): PagePalette {
  const r = record(raw);
  const out = {} as PagePalette;
  for (const k of PALETTE_FIELDS) {
    const v = r[k];
    if (!isPlainColour(v)) throw new Error("not a colour");
    out[k] = v;
  }
  return out;
}

const themeInfo = (m: ThemeManifest) => ({ ...m, hasScene: !!m.scene, hasPreview: !!m.wallpaper || !!m.scene });

function num(v: unknown): number {
  if (typeof v !== "number") throw new Error("expected a number");
  return v;
}

/**
 * What the Appearance settings and the New Tab page ask for: installed themes, the New Tab wallpaper,
 * profile avatars and the palette reported for browser-drawn pages. Port of commands/themes.rs and the
 * picture commands of commands/newtab.rs and commands/profiles.rs.
 */
export function registerAppearanceCommands(engine: BrowserEngine, themes: ThemesStore, profiles: ProfilesStore): void {
  // ---- themes -----------------------------------------------------------------------------------

  engine.commands.register("list_themes", { allow: UI, validate: noArgs, handler: () => themes.list().map(themeInfo) });
  engine.commands.register("pick_and_install_theme", {
    allow: UI,
    validate: noArgs,
    // The folder is chosen here, with the system dialog, not named by the page: a page that could name a folder could ask for any folder to be read.
    handler: async () => {
      const folder = await pickFolder();
      if (!folder) return null;
      const installed = themes.install(folder);
      engine.broadcast("themes-changed", null);
      return themeInfo(installed);
    },
  });
  engine.commands.register("remove_theme", {
    allow: UI,
    validate: (raw) => ({ id: str(record(raw).id, 64) }),
    handler: (a) => {
      const removed = themes.remove(a.id);
      if (removed) engine.broadcast("themes-changed", null);
      return removed;
    },
  });
  engine.commands.register("get_theme_scene", { allow: UI, validate: (raw) => ({ id: str(record(raw).id, 64) }), handler: (a) => themes.sceneDataUrl(a.id) });
  engine.commands.register("get_theme_preview", { allow: UI, validate: (raw) => ({ id: str(record(raw).id, 64) }), handler: (a) => themes.previewDataUrl(a.id) });

  // ---- New Tab wallpaper (one per profile) ------------------------------------------------------

  const wallpaper = () => images.wallpaperPath(profiles.dirOf(profiles.activeId()));
  const wallpaperChanged = () => engine.broadcast("newtab-wallpaper-changed", null);
  engine.commands.register("get_newtab_wallpaper", { allow: UI, validate: noArgs, handler: () => images.stored(wallpaper()) });
  engine.commands.register("set_newtab_wallpaper", {
    allow: UI,
    validate: noArgs,
    handler: async () => {
      const source = await pickFile(IMAGE_FILTER);
      if (!source) return false;
      images.store(source, wallpaper());
      wallpaperChanged();
      return true;
    },
  });
  // Choosing a picture drops the person into framing it; Cancel there means "not this one", and brings the old one back.
  engine.commands.register("restore_newtab_wallpaper", {
    allow: UI,
    validate: noArgs,
    handler: () => {
      images.restore(wallpaper());
      wallpaperChanged();
    },
  });
  engine.commands.register("set_newtab_wallpaper_position", {
    allow: UI,
    validate: (raw) => ({ x: num(record(raw).x), y: num(record(raw).y) }),
    handler: (a) => {
      images.setFocus(wallpaper(), a);
      wallpaperChanged();
    },
  });
  engine.commands.register("clear_newtab_wallpaper", {
    allow: UI,
    validate: noArgs,
    handler: () => {
      images.remove(wallpaper());
      wallpaperChanged();
    },
  });

  // ---- profile avatars --------------------------------------------------------------------------

  // The id becomes part of a path, so it must name a profile that exists before anything touches the disk.
  const avatar = (id: string): string | null => (profiles.has(id) ? images.avatarPath(profiles.dirOf(id)) : null);
  const idArg = (raw: unknown) => ({ id: str(record(raw).id, 64) });
  const profilesChanged = () => engine.broadcast("profiles-changed", null);
  engine.commands.register("get_profile_avatar", {
    allow: UI,
    validate: idArg,
    handler: (a) => {
      const file = avatar(a.id);
      return file ? images.stored(file) : null;
    },
  });
  engine.commands.register("set_profile_avatar", {
    allow: UI,
    validate: idArg,
    handler: async (a) => {
      const source = await pickFile(IMAGE_FILTER);
      if (!source) return false;
      const file = avatar(a.id);
      if (!file) throw new Error("That profile no longer exists.");
      images.store(source, file);
      profilesChanged();
      return true;
    },
  });
  engine.commands.register("set_profile_avatar_position", {
    allow: UI,
    validate: (raw) => ({ ...idArg(raw), x: num(record(raw).x), y: num(record(raw).y) }),
    handler: (a) => {
      const file = avatar(a.id);
      if (!file) throw new Error("That profile no longer exists.");
      images.setFocus(file, a);
      profilesChanged();
    },
  });
  engine.commands.register("restore_profile_avatar", {
    allow: UI,
    validate: idArg,
    handler: (a) => {
      const file = avatar(a.id);
      if (file) images.restore(file);
      profilesChanged();
    },
  });
  engine.commands.register("clear_profile_avatar", {
    allow: UI,
    validate: idArg,
    handler: (a) => {
      const file = avatar(a.id);
      if (file) images.remove(file);
      profilesChanged();
    },
  });

  // ---- the palette for pages the browser draws in a tab -----------------------------------------

  engine.commands.register("set_page_theme", {
    allow: UI,
    validate: (raw) => ({ palette: parsePalette(record(raw).palette) }),
    handler: (a) => {
      palette = a.palette;
    },
  });
}
