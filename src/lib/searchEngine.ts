import { CustomEngine, Settings } from "./ipcApi";

export interface SearchEngineOption {
  id: string;
  label: string;
  urlTemplate: string;
}

export const SEARCH_ENGINES: SearchEngineOption[] = [
  { id: "google", label: "Google", urlTemplate: "https://www.google.com/search?q=%s" },
  { id: "duckduckgo", label: "DuckDuckGo", urlTemplate: "https://duckduckgo.com/?q=%s" },
  { id: "bing", label: "Bing", urlTemplate: "https://www.bing.com/search?q=%s" },
  { id: "yandex", label: "Yandex", urlTemplate: "https://yandex.ru/search/?text=%s" },
];

const DEFAULT_TEMPLATE = SEARCH_ENGINES[0].urlTemplate;

export const RESERVED_ENGINE_KEYWORDS: string[] = [
  ...SEARCH_ENGINES.map((e) => e.id),
  "custom",
];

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
    template = customTemplate && customTemplate.includes("%s") && /^https?:\/\//i.test(customTemplate.trim()) ? customTemplate : DEFAULT_TEMPLATE;
  } else {
    template = SEARCH_ENGINES.find((e) => e.id === engineId)?.urlTemplate ?? DEFAULT_TEMPLATE;
  }
  const wellFormed = query.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "�");
  return template.split("%s").join(encodeURIComponent(wellFormed));
}

export function activeSearchEngineId(settings: Settings, incognito: boolean): string {
  return incognito && settings.incognitoSearchEngine
    ? settings.incognitoSearchEngine
    : settings.searchEngine;
}
