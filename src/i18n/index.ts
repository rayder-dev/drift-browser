import { useSyncExternalStore } from "react";
import { invoke } from "@ipc/core";
import { listen } from "../lib/events";
import { installTypingSounds } from "../lib/typingSounds";
import { setSoundsEnabled } from "../lib/uiSounds";
import { RU, RU_PLURALS } from "./ru";

export type UiLanguage = "en" | "ru";

const DICTIONARIES: Record<UiLanguage, Record<string, string> | null> = { en: null, ru: RU };

function systemLanguage(): UiLanguage {
  const tag = typeof navigator !== "undefined" ? navigator.language || "" : "";
  return tag.toLowerCase().startsWith("ru") ? "ru" : "en";
}

export function resolveUiLanguage(setting: string | null | undefined): UiLanguage {
  return setting === "ru" || setting === "en" ? setting : systemLanguage();
}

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

export function N_(text: string): string {
  return text;
}

export function t(text: string, vars?: Record<string, unknown>): string {
  const dictionary = DICTIONARIES[current];
  return fill((dictionary && dictionary[text]) || text, vars);
}

export function fixed1(value: number): string {
  return value.toLocaleString(current, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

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

export function tabTitle(tab: { url: string; title: string }): string {
  if (!tab.url.startsWith("browser://")) return tab.title;
  const title = tab.title || "New Tab";
  return INTERNAL_PAGE_TITLES.includes(title) ? t(title) : title;
}

function russianForm(n: number): 0 | 1 | 2 {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (abs >= 11 && abs <= 14) return 2;
  if (last === 1) return 0;
  if (last >= 2 && last <= 4) return 1;
  return 2;
}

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

export function useT(): typeof t {
  useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
  return t;
}

let started = false;

export function initI18n(): void {
  if (started) return;
  started = true;
  setUiLanguage(current);
  invoke<string>("get_ui_language")
    .then((setting) => setUiLanguage(resolveUiLanguage(setting)))
    .catch(() => {});
  installTypingSounds();
  invoke<{ interfaceSounds?: boolean; interfaceSoundsVolume?: number; typingSounds?: boolean }>("get_settings")
    .then((s) => setSoundsEnabled(s.interfaceSounds, s.interfaceSoundsVolume, s.typingSounds))
    .catch(() => {});
  listen<{ uiLanguage?: string; interfaceSounds?: boolean; interfaceSoundsVolume?: number; typingSounds?: boolean }>("settings-changed", (event) => {
    setUiLanguage(resolveUiLanguage(event.payload.uiLanguage));
    setSoundsEnabled(event.payload.interfaceSounds, event.payload.interfaceSoundsVolume, event.payload.typingSounds);
  }).catch(() => {});
}
