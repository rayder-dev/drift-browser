import { N_ } from "../i18n";
// Shared theme-system logic: the selectable options, persistence, and the
// custom-palette color model.
//
// Cut down from a 14-palette set (see git history for the color reasoning
// that grew and then pruned it) to exactly three: Light, Dark, and Custom.
// Every fixed palette besides the two anchors was somebody's near-duplicate
// of one of them at swatch size, and maintaining fourteen hand-tuned color
// sets is a worse trade than letting a person who wants something else pick
// their own two colors directly. `migrateSelection` below is what keeps a
// saved preference naming one of the removed palettes from landing on an
// unstyled window.
export type FixedThemeId = "light" | "dark" | "custom";
export type ThemeSelection = FixedThemeId;

export const STORAGE_KEY = "fjord-theme";

export interface ThemeMeta {
  id: ThemeSelection;
  label: string;
}

export const THEMES: ThemeMeta[] = [
  { id: "light", label: N_("Light") },
  { id: "dark", label: N_("Dark") },
  { id: "custom", label: N_("Custom") },
];

/** The two colors a Custom theme is built from — everything else (borders,
 * secondary text, the accent) is derived from these via `color-mix()` in
 * theme.css rather than asking for five more pickers. */
export interface CustomColors {
  panel: string;
  text: string;
  /** Optional: colors saved before presets existed have none, and the
   * accent is then derived from the text color as it always was. */
  accent?: string;
}

export const CUSTOM_STORAGE_KEY = "fjord-theme-custom";

/** Dark-theme-adjacent starting point for someone who has never touched
 * Custom before — picking it should look like a reasonable dark theme on
 * the first click, not black-on-black or an unstyled flash. */
export const DEFAULT_CUSTOM_COLORS: CustomColors = { panel: "#26282e", text: "#ecedef" };

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/** Whether the engine's own controls (the list a <select> drops down, its
 * scrollbars) should be drawn dark or light on this panel colour: the
 * perceived brightness of the colour decides, since a custom theme can be
 * anything. A value that is not a colour counts as dark, as the default does. */
export function colorSchemeFor(panel: string): "dark" | "light" {
  if (!HEX_COLOR.test(panel)) return "dark";
  const red = parseInt(panel.slice(1, 3), 16);
  const green = parseInt(panel.slice(3, 5), 16);
  const blue = parseInt(panel.slice(5, 7), 16);
  return red * 0.299 + green * 0.587 + blue * 0.114 < 140 ? "dark" : "light";
}

/** Validates a stored (or IPC-broadcast) custom-color pair before it's
 * trusted enough to reach a CSS custom property. `<input type="color">`
 * only ever produces a 6-digit `#rrggbb` string, so anything else here is a
 * hand-edited or corrupted localStorage entry — same shape of concern
 * `migrateSelection` already handles for the selection itself. */
export function parseCustomColors(raw: string | null): CustomColors | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "panel" in parsed &&
      "text" in parsed &&
      typeof (parsed as CustomColors).panel === "string" &&
      typeof (parsed as CustomColors).text === "string" &&
      HEX_COLOR.test((parsed as CustomColors).panel) &&
      HEX_COLOR.test((parsed as CustomColors).text)
    ) {
      const { panel, text, accent } = parsed as CustomColors;
      return typeof accent === "string" && HEX_COLOR.test(accent) ? { panel, text, accent } : { panel, text };
    }
    return null;
  } catch {
    return null;
  }
}

/** Where the reader's *own* colours are kept, apart from whichever preset
 * is on. Presets and own colours used to share one slot, so picking "Nord"
 * overwrote the colours someone had made — and there was no way back to
 * them, only to edit whatever preset happened to be selected. */
export const OWN_STORAGE_KEY = "fjord-theme-own";

export function getInitialOwnColors(): CustomColors {
  return parseCustomColors(localStorage.getItem(OWN_STORAGE_KEY)) ?? DEFAULT_CUSTOM_COLORS;
}

export function getInitialCustomColors(): CustomColors {
  return parseCustomColors(localStorage.getItem(CUSTOM_STORAGE_KEY)) ?? DEFAULT_CUSTOM_COLORS;
}

/** Whether `hour` falls in the browser's own "it's dark out" window —
 * 21:00 to 05:00. Split out from the old auto-theme feature (removed along
 * with every palette besides Light/Dark) because `useForceDarkSchedule`
 * still needs a day/night boundary for forcing *page* content dark on a
 * schedule, independent of whichever of the three theme options the person
 * has the browser's own chrome pinned to. */
export function isNightHour(hour: number): boolean {
  return hour < 5 || hour >= 21;
}

export function currentHour(): number {
  return new Date().getHours();
}

/** Themes that no longer exist, and what someone using one gets instead.
 *
 * A saved selection outlives the palette it names: the preference sits in
 * localStorage until it is next written, and a `data-theme` nothing styles
 * is not "the old theme" but an unpainted window — the browser's own pages
 * fall back to whatever the bare `:root` block happens to define. Every
 * light-family palette maps to `light`, every dark-family one (including
 * the old `auto` mode, and the four "unique" personality themes, all of
 * which had dark backgrounds) maps to `dark` — the nearest thing to what
 * that window looked like yesterday.
 */
const REPLACED: Record<string, ThemeSelection> = {
  mist: "light",
  lilac: "light",
  dune: "light",
  moss: "light",
  rose: "light",
  contrast: "light",
  auto: "light",
  nord: "dark",
  mocha: "dark",
  plum: "dark",
  sand: "light",
  lavender: "light",
  amoled: "dark",
  graphite: "dark",
  "contrast-dark": "dark",
  terminal: "dark",
  synthwave: "dark",
  blueprint: "dark",
  bloodmoon: "dark",
};

/** The theme to actually use for a stored selection — see `REPLACED`. Also
 * the gate for values that were never a theme at all, which is what a
 * hand-edited or half-written localStorage entry looks like. */
export function migrateSelection(saved: string | null): ThemeSelection | null {
  if (!saved) return null;
  if (saved in REPLACED) return REPLACED[saved];
  return THEMES.some((t) => t.id === saved) ? (saved as ThemeSelection) : null;
}

/** On first load: saved preference wins; otherwise dark if the OS prefers
 * dark, else light. */
export function getInitialSelection(): ThemeSelection {
  const saved = migrateSelection(localStorage.getItem(STORAGE_KEY));
  if (saved) return saved;
  if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
    return "dark";
  }
  return "light";
}

// Used only to paint the small preview swatch dot next to Light/Dark in the
// theme picker — Custom's swatch is its own live `panel` color instead, see
// `swatchColorFor`.
export const ACCENT_BY_THEME: Record<"light" | "dark", string> = {
  light: "#3454D1",
  dark: "#6C87F5",
};

/** The color a theme option's swatch dot should show. Light/Dark show their
 * fixed accent; Custom shows whatever panel color is currently set, since
 * it has no fixed accent of its own to show instead. */
export function swatchColorFor(id: FixedThemeId, custom: CustomColors): string {
  return id === "custom" ? custom.accent ?? custom.panel : ACCENT_BY_THEME[id];
}

/** A ready-made Custom theme: three colors chosen to sit well together.
 *
 * These replaced rows of raw swatches (pastel, metallic, vivid) offered for
 * the panel and the text separately. Any two chips could be combined, and
 * most combinations were unreadable or garish — picking a theme meant
 * finding a pair that worked by trial. A preset is a pair that already
 * works, plus an accent, which the old two-color model could only derive
 * from the text color and so always came out grey.
 *
 * Accents are dark enough on the light presets, and light enough on the dark
 * ones, to carry the panel color as text on top of them (`--on-accent` in
 * theme.css). */
export interface ThemePreset {
  id: string;
  label: string;
  colors: Required<CustomColors>;
}

export const THEME_PRESETS: ThemePreset[] = [
  { id: "forest", label: N_("Forest"), colors: { panel: "#1c2621", text: "#dce8df", accent: "#8cc7a1" } },
  { id: "ocean", label: N_("Ocean"), colors: { panel: "#15202b", text: "#d8e3ee", accent: "#6cb4e4" } },
  { id: "amber", label: N_("Amber"), colors: { panel: "#221e1a", text: "#ede4da", accent: "#e0a96d" } },
  { id: "ruby", label: N_("Ruby"), colors: { panel: "#2a171b", text: "#f0dfe2", accent: "#e5707f" } },
  { id: "teal", label: N_("Teal"), colors: { panel: "#0e2a2c", text: "#d5eeec", accent: "#36c4b8" } },
  { id: "ink", label: N_("Ink"), colors: { panel: "#1b1c3a", text: "#dfe0f5", accent: "#8c93ff" } },
  { id: "mint", label: N_("Mint"), colors: { panel: "#e8f3ee", text: "#23352d", accent: "#2a7458" } },
  { id: "lime", label: N_("Lime"), colors: { panel: "#16190f", text: "#e6edd0", accent: "#b5e03a" } },
  { id: "peach", label: N_("Peach"), colors: { panel: "#fbede4", text: "#48291f", accent: "#cf5a2e" } },
  { id: "lemon", label: N_("Lemon"), colors: { panel: "#fbf6d9", text: "#3d3512", accent: "#8f6b00" } },
];

/** Palettes that came from installed themes (see lib/themePacks.ts). Treated
 * like presets where it matters: colours that are exactly one of them are not
 * "the reader's own", so applying a theme does not overwrite the colours the
 * person made themselves. */
let extraPalettes: Required<CustomColors>[] = [];

export function registerExtraPresets(palettes: Required<CustomColors>[]): void {
  extraPalettes = palettes;
}

/** The preset these colors are, if they are exactly one. */
export function matchPreset(colors: CustomColors): ThemePreset | null {
  const same = (a?: string, b?: string) => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();
  return (
    THEME_PRESETS.find(
      (p) => same(p.colors.panel, colors.panel) && same(p.colors.text, colors.text) && same(p.colors.accent, colors.accent),
    ) ?? null
  );
}

/** Whether these colors are exactly an installed theme's palette. */
export function isThemePalette(colors: CustomColors): boolean {
  const same = (a?: string, b?: string) => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();
  return extraPalettes.some((p) => same(p.panel, colors.panel) && same(p.text, colors.text) && same(p.accent, colors.accent));
}

/** What the fixed Light and Dark themes look like, for their preview cards —
 * the same values theme.css gives `--bg-panel`, `--text-primary`, `--accent`. */
export const FIXED_PREVIEW: Record<"light" | "dark", Required<CustomColors>> = {
  light: { panel: "#ffffff", text: "#1b1e24", accent: "#3454d1" },
  dark: { panel: "#26282e", text: "#ecedef", accent: "#6c87f5" },
};
