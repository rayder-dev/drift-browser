import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "../lib/events";
import { RU, RU_PLURALS } from "./ru";

// The browser's interface language.
//
// Strings are keyed by their English text: `t("New tab")`. English needs no
// dictionary at all, and a string nobody has translated yet shows in
// English rather than as a blank or a key name. `coverage.test.ts` fails
// the build for any `t("…")` in the source that Russian has no entry for.
//
// The language is `Settings::ui_language` — "auto", "en" or "ru" — which
// every page reads once at startup (`get_ui_language`, the one thing a page
// needs from the settings) and then follows through `settings-changed`, so
// switching it in Settings re-renders every open page at once.

export type UiLanguage = "en" | "ru";

const DICTIONARIES: Record<UiLanguage, Record<string, string> | null> = { en: null, ru: RU };

function systemLanguage(): UiLanguage {
  const tag = typeof navigator !== "undefined" ? navigator.language || "" : "";
  return tag.toLowerCase().startsWith("ru") ? "ru" : "en";
}

/** `Settings::ui_language` to the language actually shown. */
export function resolveUiLanguage(setting: string | null | undefined): UiLanguage {
  return setting === "ru" || setting === "en" ? setting : systemLanguage();
}

// Starts at the system's guess so the first render is already in the right
// language on the common path, before the stored choice has come back.
let current: UiLanguage = systemLanguage();
const listeners = new Set<() => void>();

export function getUiLanguage(): UiLanguage {
  return current;
}

export function setUiLanguage(language: UiLanguage): void {
  if (typeof document !== "undefined") document.documentElement.lang = language;
  if (language === current) return;
  current = language;
  listeners.forEach((notify) => notify());
}

export function subscribeUiLanguage(notify: () => void): () => void {
  listeners.add(notify);
  return () => listeners.delete(notify);
}

function fill(text: string, vars?: Record<string, unknown>): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in vars ? String(vars[name]) : match,
  );
}

/** Marks a string for translation without translating it — for labels in
 * module-level constants, which are built once at import and so cannot be
 * translated there. Whoever renders the label calls `t(item.label)`. The
 * coverage test treats `N_("…")` like `t("…")`. */
export function N_(text: string): string {
  return text;
}

/** `text` in the interface language, with `{name}` placeholders filled. */
export function t(text: string, vars?: Record<string, unknown>): string {
  const dictionary = DICTIONARIES[current];
  return fill((dictionary && dictionary[text]) || text, vars);
}

/** `value` to one decimal place, with the interface language's decimal
 * separator: "3,0 МБ" in Russian, where `toFixed` printed "3.0 МБ". */
export function fixed1(value: number): string {
  return value.toLocaleString(current, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

/** Titles Rust gives the browser's own pages (`internal_page_identity` in
 * src-tauri/src/commands/tabs.rs), marked here so the coverage test holds
 * them to having a translation. */
const INTERNAL_PAGE_TITLES = [
  N_("New Tab"),
  N_("History"),
  N_("Bookmarks"),
  N_("Downloads"),
  N_("Extensions"),
  N_("Tracker Activity"),
  N_("Screenshot"),
  N_("Site Permissions"),
  N_("Saved Articles"),
  N_("Settings"),
  N_("Hidden bookmarks"),
];

/** A tab's title as the strip shows it: one of the browser's own pages is
 * named in the interface language; a website's title is its own and left
 * exactly as the site wrote it. */
export function tabTitle(tab: { url: string; title: string }): string {
  if (!tab.url.startsWith("browser://")) return tab.title;
  const title = tab.title || "New Tab";
  return INTERNAL_PAGE_TITLES.includes(title) ? t(title) : title;
}

/** Russian: 1 вкладка, 2–4 вкладки, 5–20 вкладок, 21 вкладка… */
function russianForm(n: number): 0 | 1 | 2 {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (abs >= 11 && abs <= 14) return 2;
  if (last === 1) return 0;
  if (last >= 2 && last <= 4) return 1;
  return 2;
}

/** A count with its noun: `tn(3, "{n} tab", "{n} tabs")`. Russian's three
 * forms live in `RU_PLURALS`, keyed by the English singular. */
export function tn(
  n: number,
  one: string,
  other: string,
  vars?: Record<string, unknown>,
): string {
  const all = { n, ...vars };
  if (current === "ru") {
    const forms = RU_PLURALS[one];
    if (forms) return fill(forms[russianForm(n)], all);
  }
  return fill(n === 1 ? one : other, all);
}

/** For components: re-renders them when the language changes. Returns `t`
 * so a component can write `const t = useT();` and nothing else changes. */
export function useT(): typeof t {
  useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
  return t;
}

let started = false;

/** Called once from each page's entry point. */
export function initI18n(): void {
  if (started) return;
  started = true;
  setUiLanguage(current);
  invoke<string>("get_ui_language")
    .then((setting) => setUiLanguage(resolveUiLanguage(setting)))
    .catch(() => {});
  listen<{ uiLanguage?: string }>("settings-changed", (event) =>
    setUiLanguage(resolveUiLanguage(event.payload.uiLanguage)),
  ).catch(() => {});
}
