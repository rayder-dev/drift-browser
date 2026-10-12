import { CustomEngine, Settings } from "./tauriApi";

export interface SearchEngineOption {
  id: string;
  label: string;
  urlTemplate: string;
}

// %s is replaced with the URL-encoded query. Order here is the order shown
// in SettingsPanel's dropdown.
export const SEARCH_ENGINES: SearchEngineOption[] = [
  { id: "google", label: "Google", urlTemplate: "https://www.google.com/search?q=%s" },
  { id: "duckduckgo", label: "DuckDuckGo", urlTemplate: "https://duckduckgo.com/?q=%s" },
  { id: "bing", label: "Bing", urlTemplate: "https://www.bing.com/search?q=%s" },
  { id: "yandex", label: "Yandex", urlTemplate: "https://yandex.ru/search/?text=%s" },
];

const DEFAULT_TEMPLATE = SEARCH_ENGINES[0].urlTemplate;

/** Keywords a custom engine may not claim, because `Settings.searchEngine`
 * already means these. `buildSearchUrl` resolves an id against the custom
 * engines before the built-in table (it has to — that is how a keyword
 * engine gets to be the default one), so an engine keyworded `google` did
 * not join the list, it took Google's place: the dropdown still read
 * "Google" and searched somewhere else entirely. Mirrored by
 * `RESERVED_ENGINE_KEYWORDS` in src-tauri/src/settings/storage.rs, which is
 * where it is actually enforced. */
export const RESERVED_ENGINE_KEYWORDS: string[] = [
  ...SEARCH_ENGINES.map((e) => e.id),
  "custom",
];

/** Builds a search URL for `query` using `engineId` ("custom" pairs with
 * `customTemplate`, e.g. Settings.customSearchUrl). Falls back to Google's
 * template for an unrecognized id or an empty/malformed custom one, rather
 * than producing a broken URL. */
export function buildSearchUrl(
  query: string,
  engineId: string,
  customTemplate?: string,
  customEngines?: CustomEngine[],
): string {
  let template: string;
  const byKeyword = customEngines?.find((e) => e.keyword === engineId);
  if (byKeyword) {
    template = byKeyword.urlTemplate;
  } else if (engineId === "custom") {
    template = customTemplate && customTemplate.includes("%s") ? customTemplate : DEFAULT_TEMPLATE;
  } else {
    template = SEARCH_ENGINES.find((e) => e.id === engineId)?.urlTemplate ?? DEFAULT_TEMPLATE;
  }
  // Every `%s`, not just the first: `String.replace` with a string pattern
  // substitutes one occurrence, so a custom template repeating the query
  // (some engines want it in a language or scope parameter as well) came out
  // half-filled, with a literal `%s` left in the URL. `split`/`join` also
  // avoids `replace`'s `$&`-style patterns being interpreted in the
  // replacement text.
  // A lone surrogate (a half of an emoji, which pasting can leave behind) makes
  // `encodeURIComponent` throw, and the throw ended the search with nothing
  // shown. It becomes the replacement character, as a URL would carry it.
  const wellFormed = query.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "�");
  return template.split("%s").join(encodeURIComponent(wellFormed));
}

/** The engine id that actually applies right now, which is not always
 * `Settings.searchEngine`: an incognito tab uses `incognitoSearchEngine`
 * when one is configured, and an empty value there means "same as
 * everywhere else".
 *
 * Every path that turns typed text into a search URL has to agree on this.
 * They did not: the address bar's dropdown passed the plain
 * `settings.searchEngine`, so picking a suggestion inside an incognito tab
 * searched on the ordinary engine — the one thing that setting exists to
 * prevent — while pressing Enter on the same text went to the right one.
 */
export function activeSearchEngineId(settings: Settings, incognito: boolean): string {
  return incognito && settings.incognitoSearchEngine
    ? settings.incognitoSearchEngine
    : settings.searchEngine;
}
