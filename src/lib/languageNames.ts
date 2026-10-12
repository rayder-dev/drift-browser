import { getUiLanguage, t, N_ } from "../i18n";
/**
 * Human names for the language codes Mozilla's translation models use.
 *
 * Built on `Intl.DisplayNames`, which the engine already ships, rather than a
 * hand-written table of a hundred entries that would go stale and be wrong in
 * whatever language the reader is not using. The table below is only for codes
 * `Intl` renders poorly or not at all.
 */

/** Codes `Intl.DisplayNames` gets wrong, is inconsistent about, or lacks. */
const OVERRIDES: Record<string, string> = {
  // Intl renders these as bare abbreviations in some runtimes.
  nn: N_("Norwegian (Nynorsk)"),
  nb: N_("Norwegian (Bokmål)"),
  // Serbo-Croatian variants Intl labels only by region.
  "sr-Cyrl": N_("Serbian (Cyrillic)"),
  "sr-Latn": N_("Serbian (Latin)"),
  // Mozilla publishes these with non-standard codes.
  zh: N_("Chinese"),
  he: N_("Hebrew"),
};

const displays = new Map<string, Intl.DisplayNames | null>();
function displayNames(): Intl.DisplayNames | null {
  // In the interface language, like the rest of the browser's own text. The
  // language a model translates *into* is a separate thing: naming German
  // "немецкий" inside an otherwise English window only ever read as a bug.
  const language = getUiLanguage();
  if (displays.has(language)) return displays.get(language) ?? null;
  let display: Intl.DisplayNames | null;
  try {
    display = new Intl.DisplayNames([language], { type: "language" });
  } catch {
    // Ancient runtime without Intl.DisplayNames: fall through to the raw code,
    // which is still readable ("de → en") if unlovely.
    display = null;
  }
  displays.set(language, display);
  return display;
}

/** A readable name for a language code, falling back to the code itself. */
export function languageName(code: string): string {
  if (OVERRIDES[code]) return t(OVERRIDES[code]);
  const name = displayNames()?.of(code);
  if (!name || name === code) return code.toUpperCase();
  // Some locales return a lowercase name; a list reads better with each
  // entry capitalised.
  return name.charAt(0).toUpperCase() + name.slice(1);
}
