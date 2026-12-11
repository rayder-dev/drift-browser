import { N_ } from "../i18n";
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

export interface CustomColors {
  panel: string;
  text: string;
  accent?: string;
}

export const CUSTOM_STORAGE_KEY = "fjord-theme-custom";

export const DEFAULT_CUSTOM_COLORS: CustomColors = { panel: "#26282e", text: "#ecedef" };

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export function colorSchemeFor(panel: string): "dark" | "light" {
  if (!HEX_COLOR.test(panel)) return "dark";
  const red = parseInt(panel.slice(1, 3), 16);
  const green = parseInt(panel.slice(3, 5), 16);
  const blue = parseInt(panel.slice(5, 7), 16);
  return red * 0.299 + green * 0.587 + blue * 0.114 < 140 ? "dark" : "light";
}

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

export const OWN_STORAGE_KEY = "fjord-theme-own";

export function getInitialOwnColors(): CustomColors {
  return parseCustomColors(localStorage.getItem(OWN_STORAGE_KEY)) ?? DEFAULT_CUSTOM_COLORS;
}

export function getInitialCustomColors(): CustomColors {
  return parseCustomColors(localStorage.getItem(CUSTOM_STORAGE_KEY)) ?? DEFAULT_CUSTOM_COLORS;
}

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

export function migrateSelection(saved: string | null): ThemeSelection | null {
  if (!saved) return null;
  if (saved in REPLACED) return REPLACED[saved];
  return THEMES.some((t) => t.id === saved) ? (saved as ThemeSelection) : null;
}

export function getInitialSelection(): ThemeSelection {
  const saved = migrateSelection(localStorage.getItem(STORAGE_KEY));
  if (saved) return saved;
  if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
    return "dark";
  }
  return "light";
}

export const ACCENT_BY_THEME: Record<"light" | "dark", string> = {
  light: "#3454D1",
  dark: "#6C87F5",
};

export function swatchColorFor(id: FixedThemeId, custom: CustomColors): string {
  return id === "custom" ? custom.accent ?? custom.panel : ACCENT_BY_THEME[id];
}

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

let extraPalettes: Required<CustomColors>[] = [];

export function registerExtraPresets(palettes: Required<CustomColors>[]): void {
  extraPalettes = palettes;
}

export function matchPreset(colors: CustomColors): ThemePreset | null {
  const same = (a?: string, b?: string) => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();
  return (
    THEME_PRESETS.find(
      (p) => same(p.colors.panel, colors.panel) && same(p.colors.text, colors.text) && same(p.colors.accent, colors.accent),
    ) ?? null
  );
}

export function isThemePalette(colors: CustomColors): boolean {
  const same = (a?: string, b?: string) => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();
  return extraPalettes.some((p) => same(p.panel, colors.panel) && same(p.text, colors.text) && same(p.accent, colors.accent));
}

export const FIXED_PREVIEW: Record<"light" | "dark", Required<CustomColors>> = {
  light: { panel: "#ffffff", text: "#1b1e24", accent: "#3454d1" },
  dark: { panel: "#26282e", text: "#ecedef", accent: "#6c87f5" },
};
