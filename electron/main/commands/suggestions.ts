import type { Bookmark, BookmarksStore } from "../bookmarks/storage";
import type { HiddenLock } from "../bookmarks/lock";
import type { BrowserEngine } from "../engine/BrowserEngine";
import type { HistoryEntry, HistoryStore } from "../history/storage";
import { record, str } from "../ipc/validate";
import type { SettingsStore } from "../settings/settings";

const SEARCH_LIMIT = 5;
const VISIBLE_ROWS = 5;
const HISTORY_WITH_SEARCH = 2;
const BOOKMARKS_WITH_SEARCH = 1;
const SEARCH_TIMEOUT_MS = 1500;
const MATCHES_BEFORE_FILTER = 200;

export interface SuggestionsResult {
  history: HistoryEntry[];
  bookmarks: Bookmark[];
  search: string[];
}

export function suggestUrl(engine: string, query: string): string | null {
  const q = encodeURIComponent(query);
  switch (engine) {
    case "google":
      return `https://suggestqueries.google.com/complete/search?client=firefox&ie=utf-8&oe=utf-8&q=${q}`;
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

export function parseSuggestions(body: unknown): string[] {
  if (!Array.isArray(body)) return [];
  if (Array.isArray(body[1])) return body[1].filter((v): v is string => typeof v === "string").slice(0, SEARCH_LIMIT);
  return body
    .map((v) => (typeof v === "object" && v !== null ? ((v as Record<string, unknown>).phrase ?? (v as Record<string, unknown>).suggestion) : undefined))
    .filter((v): v is string => typeof v === "string")
    .slice(0, SEARCH_LIMIT);
}

export function looksLikeAddress(query: string): boolean {
  const q = query.trim();
  return q !== "" && !/\s/.test(q) && (q.includes("://") || q.includes("/"));
}

export function decodeBody(bytes: Uint8Array, contentType: string | null): string {
  const charset = /charset=["']?([\w-]+)/i.exec(contentType ?? "")?.[1];
  try {
    return new TextDecoder(charset ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

async function fetchSearchSuggestions(query: string, engine: string): Promise<string[]> {
  const url = query.trim() === "" ? null : suggestUrl(engine, query);
  if (!url) return [];
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS) });
    return parseSuggestions(JSON.parse(decodeBody(new Uint8Array(await res.arrayBuffer()), res.headers.get("content-type"))));
  } catch {
    return [];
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
        .search(a.query, bookmarkLimit === 0 ? 0 : MATCHES_BEFORE_FILTER)
        .filter((b) => !(!lock.isOpen() && b.hidden))
        .filter((b) => !/^\s*javascript:/i.test(b.url))
        .filter((b) => !seen.has(b.url))
        .slice(0, bookmarkLimit);
      return { history: hist, bookmarks: marks, search };
    },
  });
}
