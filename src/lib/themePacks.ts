import { listen } from "./events";
import { CustomColors, registerExtraPresets, ThemeSelection } from "./theme";
import { listThemes, ThemeInfo } from "./ipcApi";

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

export function startThemeRegistry() {
  if (started) return;
  started = true;
  load();
  void listen("themes-changed", load);
}

export function installedThemes(): ThemeInfo[] {
  return themes;
}

export function onThemesChanged(notify: () => void): () => void {
  subscribers.add(notify);
  return () => subscribers.delete(notify);
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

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

export function localized(text: { en: string; ru: string }, language: "en" | "ru"): string {
  return language === "ru" ? text.ru : text.en;
}
