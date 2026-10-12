import { listen } from "./events";
import { CustomColors, registerExtraPresets, ThemeSelection } from "./theme";
import { listThemes, ThemeInfo } from "./tauriApi";

// The themes installed from outside (see src-tauri/src/themes.rs), kept in one
// place per document so the theme hook, the New Tab scene and the Themes page
// all see the same list and hear about the same changes.
//
// A theme is its palette plus a scene. Applying one sets the palette the way
// "your own colours" does -- which already reaches every window -- and nothing
// else is stored: the scene is shown while the colours in use are exactly the
// theme's, so changing a colour by hand quietly returns the page to plain.

let themes: ThemeInfo[] = [];
let started = false;
const subscribers = new Set<() => void>();

function publish() {
  const palettes: Required<CustomColors>[] = themes.flatMap((theme) => {
    const accents = [theme.palette.accent, ...theme.accentByTime.map((w) => w.accent)];
    return accents.map((accent) => ({ panel: theme.palette.panel, text: theme.palette.text, accent }));
  });
  registerExtraPresets(palettes);
  subscribers.forEach((notify) => notify());
}

function load() {
  void listThemes()
    .then((list) => {
      themes = list;
      publish();
    })
    .catch(() => undefined);
}

/** Starts reading the installed themes in this document, once. */
export function startThemeRegistry() {
  if (started) return;
  started = true;
  load();
  void listen("themes-changed", load);
}

export function installedThemes(): ThemeInfo[] {
  return themes;
}

/** Calls `notify` whenever the installed themes change; returns the way out. */
export function onThemesChanged(notify: () => void): () => void {
  subscribers.add(notify);
  return () => subscribers.delete(notify);
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The installed theme whose palette these colours are, if any. Only the
 * custom palette can be one: Light and Dark are the browser's own. */
export function themeForColors(selection: ThemeSelection, colors: CustomColors, list: ThemeInfo[] = themes): ThemeInfo | null {
  if (selection !== "custom") return null;
  return (
    list.find(
      (theme) =>
        same(theme.palette.panel, colors.panel) &&
        same(theme.palette.text, colors.text) &&
        colors.accent !== undefined &&
        [theme.palette.accent, ...theme.accentByTime.map((w) => w.accent)].some((accent) => same(accent, colors.accent ?? "")),
    ) ?? null
  );
}

function minutes(clock: string): number {
  const [h, m] = clock.split(":").map(Number);
  return h * 60 + m;
}

/** The accent a theme wants at `now`: the window that holds the time (a window
 * may run past midnight), else the theme's own accent. */
export function accentAt(theme: ThemeInfo, now: Date): string {
  const at = now.getHours() * 60 + now.getMinutes();
  for (const window of theme.accentByTime) {
    const from = minutes(window.from);
    const to = minutes(window.to);
    const inside = from <= to ? at >= from && at < to : at >= from || at < to;
    if (inside) return window.accent;
  }
  return theme.palette.accent;
}

/** What to show a person for a theme in the interface's language. */
export function localized(text: { en: string; ru: string }, language: "en" | "ru"): string {
  return language === "ru" ? text.ru : text.en;
}
