import { getUiLanguage, t, N_ } from "../i18n";

const OVERRIDES: Record<string, string> = {
  nn: N_("Norwegian (Nynorsk)"),
  nb: N_("Norwegian (Bokmål)"),
  "sr-Cyrl": N_("Serbian (Cyrillic)"),
  "sr-Latn": N_("Serbian (Latin)"),
  zh: N_("Chinese"),
  he: N_("Hebrew"),
};

const displays = new Map<string, Intl.DisplayNames | null>();
function displayNames(): Intl.DisplayNames | null {
  const language = getUiLanguage();
  if (displays.has(language)) return displays.get(language) ?? null;
  let display: Intl.DisplayNames | null;
  try {
    display = new Intl.DisplayNames([language], { type: "language" });
  } catch {
    display = null;
  }
  displays.set(language, display);
  return display;
}

export function languageName(code: string): string {
  if (OVERRIDES[code]) return t(OVERRIDES[code]);
  const name = displayNames()?.of(code);
  if (!name || name === code) return code.toUpperCase();
  return name.charAt(0).toUpperCase() + name.slice(1);
}
