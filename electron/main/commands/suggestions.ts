import type { Bookmark, BookmarksStore } from "../bookmarks/storage";
import type { HiddenLock } from "../bookmarks/lock";
import type { BrowserEngine } from "../engine/BrowserEngine";
import type { HistoryEntry, HistoryStore } from "../history/storage";
import { record, str } from "../ipc/validate";
import type { SettingsStore } from "../settings/settings";

// Port of src-tauri/src/commands/suggestions.rs: what the address bar offers while you type.

/** Suggestions asked of the search engine. */
const SEARCH_LIMIT = 5;
/** Rows the dropdown shows; with web suggestions present, history and bookmarks give way to them. */
const VISIBLE_ROWS = 5;
const HISTORY_WITH_SEARCH = 2;
const BOOKMARKS_WITH_SEARCH = 1;
const SEARCH_TIMEOUT_MS = 1500;

export interface SuggestionsResult {
  history: HistoryEntry[];
  bookmarks: Bookmark[];
  search: string[];
}

/** Where each built-in engine answers suggestion requests; a custom engine makes no lookup. */
export function suggestUrl(engine: string, query: string): string | null {
  const q = encodeURIComponent(query);
  switch (engine) {
    case "google":
      return `https://suggestqueries.google.com/complete/search?client=firefox&q=${q}`;
    case "duckduckgo":
      return `https://duckduckgo.com/ac/?type=list&q=${q}`;
    case "bing":
      return `https://api.bing.com/osjson.aspx?query=${q}`;
    case "yandex":
      return `https://suggest.yandex.ru/suggest-ff.cgi?part=${q}`;
    default:
      return null;
  }
}

/** Reads both shapes engines answer with: `[query, [suggestions…]]` and `[{phrase|suggestion}, …]`. */
export function parseSuggestions(body: unknown): string[] {
  if (!Array.isArray(body)) return [];
  if (Array.isArray(body[1])) return body[1].filter((v): v is string => typeof v === "string").slice(0, SEARCH_LIMIT);
  return body
    .map((v) => (typeof v === "object" && v !== null ? ((v as Record<string, unknown>).phrase ?? (v as Record<string, unknown>).suggestion) : undefined))
    .filter((v): v is string => typeof v === "string")
    .slice(0, SEARCH_LIMIT);
}

/** A typed address (a scheme, or a slash with no spaces) is not sent to a search engine; words are. */
export function looksLikeAddress(query: string): boolean {
  const q = query.trim();
  return q !== "" && !/\s/.test(q) && (q.includes("://") || q.includes("/"));
}

async function fetchSearchSuggestions(query: string, engine: string): Promise<string[]> {
  const url = query.trim() === "" ? null : suggestUrl(engine, query);
  if (!url) return [];
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS) });
    return parseSuggestions(JSON.parse(await res.text()));
  } catch {
    return []; // offline, slow or not JSON: the dropdown simply has no web suggestions
  }
}

export function registerSuggestionCommands(
  engine: BrowserEngine,
  settings: SettingsStore,
  history: HistoryStore,
  bookmarks: BookmarksStore,
  lock: HiddenLock,
): void {
  engine.commands.register("get_suggestions", {
    allow: ["chrome", "overlay"],
    validate: (raw) => {
      const r = record(raw);
      return { query: str(r.query, 2000), tabId: r.tabId === null || r.tabId === undefined ? null : str(r.tabId, 64) };
    },
    handler: async (a): Promise<SuggestionsResult> => {
      // A private tab asks no search engine and shows nothing of the stored history.
      const incognito = a.tabId !== null && engine.tabs.get(a.tabId)?.incognito === true;
      const s = settings.get();
      const remoteAllowed = !incognito && s.searchSuggestionsEnabled && !looksLikeAddress(a.query);
      const search = remoteAllowed ? await fetchSearchSuggestions(a.query, s.searchEngine) : [];
      if (incognito) return { history: [], bookmarks: [], search };

      const blank = a.query.trim() === "";
      const [historyLimit, bookmarkLimit] = search.length === 0 ? [VISIBLE_ROWS + 3, blank ? 0 : 3] : [HISTORY_WITH_SEARCH, BOOKMARKS_WITH_SEARCH];

      const seen = new Set<string>();
      const hist = history
        .recent(a.query, historyLimit * 20)
        .filter((h) => !seen.has(h.url) && !!seen.add(h.url))
        .slice(0, historyLimit);
      const marks = bookmarks
        .search(a.query, bookmarkLimit + hist.length)
        .filter((b) => !(!lock.isOpen() && b.hidden))
        .filter((b) => !seen.has(b.url))
        .slice(0, bookmarkLimit);
      return { history: hist, bookmarks: marks, search };
    },
  });
}
