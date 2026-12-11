import { useEffect, useMemo, useRef, useState } from "react";
import { displayUrl } from "../lib/url";
import { listen } from "../lib/events";
import { Download, Search, Trash2, Globe, Upload, X } from "lucide-react";
import { useTheme } from "../hooks/useTheme";
import {
  clearHistory,
  exportHistory,
  getHistory,
  HistoryEntry,
  importHistory,
  PageTextHit,
  removeHistoryVisit,
  searchPageText,
} from "../lib/ipcApi";
import { groupHistory, HISTORY_RANGES, HistoryRange } from "./grouping";
import styles from "./HistoryPage.module.css";
import { useDialogs } from "../components/Modal/useDialogs";
import { getUiLanguage, t, tn } from "../i18n";

const RANGE_STORAGE_KEY = "history.range";

const PAGE_SIZE = 500;

function storedRange(): HistoryRange {
  try {
    const saved = window.localStorage.getItem(RANGE_STORAGE_KEY);
    if (HISTORY_RANGES.some((r) => r.value === saved)) return saved as HistoryRange;
  } catch {
    void 0;
  }
  return "day";
}

function timeLabel(timestamp: number, withDate = false): string {
  const date = new Date(timestamp);
  const time = date.toLocaleTimeString(getUiLanguage(), { hour: "numeric", minute: "2-digit" });
  if (!withDate) return time;
  const day = date.toLocaleDateString(getUiLanguage(), { day: "numeric", month: "short" });
  return `${day}, ${time}`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function safeHref(url: string): string | undefined {
  try {
    return new URL(url).protocol === "javascript:" ? undefined : url;
  } catch {
    return undefined;
  }
}


function usePageTextHits(query: string): PageTextHit[] {
  const [hits, setHits] = useState<PageTextHit[]>([]);

  useEffect(() => {
    const needle = query.trim();
    let cancelled = false;
    const timer = setTimeout(() => {
      if (needle.length < 3) {
        if (!cancelled) setHits([]);
        return;
      }
      searchPageText(needle, 40)
        .then((found) => {
          if (!cancelled) setHits(found);
        })
        .catch(() => {
          if (!cancelled) setHits([]);
        });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  return hits;
}

export function HistoryPage() {
  useTheme();

  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState("");
  const [range, setRange] = useState<HistoryRange>(storedRange);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const messageTimer = useRef<number | undefined>(undefined);
  const clearMessageLater = (ms: number) => {
    window.clearTimeout(messageTimer.current);
    messageTimer.current = window.setTimeout(() => setImportMessage(null), ms);
  };
  useEffect(() => () => window.clearTimeout(messageTimer.current), []);
  const dialogs = useDialogs();

  function chooseRange(next: HistoryRange) {
    setRange(next);
    try {
      window.localStorage.setItem(RANGE_STORAGE_KEY, next);
    } catch {
      void 0;
    }
  }

  const [hasMore, setHasMore] = useState(false);
  const entriesRef = useRef<HistoryEntry[]>([]);
  const queryRef = useRef("");
  const loadingMoreRef = useRef(false);
  const requestRef = useRef(0);
  const sentinelRef = useRef<HTMLDivElement>(null);

  function show(result: HistoryEntry[], asked: number) {
    entriesRef.current = result;
    setEntries(result);
    setHasMore(result.length >= asked);
    setLoaded(true);
  }

  function refresh() {
    const asked = Math.max(PAGE_SIZE, entriesRef.current.length);
    const request = ++requestRef.current;
    const needle = queryRef.current.trim();
    void getHistory(needle || undefined, asked, 0)
      .then((result) => {
        if (request === requestRef.current) show(result, asked);
      })
      .catch(() => undefined);
  }

  function loadMore() {
    if (loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    const request = requestRef.current;
    const needle = queryRef.current.trim();
    void getHistory(needle || undefined, PAGE_SIZE, entriesRef.current.length)
      .then((result) => {
        if (request !== requestRef.current) return;
        entriesRef.current = [...entriesRef.current, ...result];
        setEntries(entriesRef.current);
        setHasMore(result.length >= PAGE_SIZE);
      })
      .finally(() => {
        loadingMoreRef.current = false;
      });
  }

  useEffect(() => {
    const unlisten = listen("history-changed", refresh);
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    queryRef.current = query;
    entriesRef.current = [];
    requestRef.current++;
    loadingMoreRef.current = false;
    const timer = setTimeout(refresh, query.trim() ? 200 : 0);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !hasMore || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (seen) => {
        if (seen.some((s) => s.isIntersecting)) loadMore();
      },
      { rootMargin: "800px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, entries.length]);

  async function handleImport() {
    const added = await importHistory().catch(() => null);
    if (added === null) {
      setImportMessage(t("Couldn’t read that file."));
      clearMessageLater(4000);
      return;
    }
    if (added > 0) {
      setImportMessage(tn(added, "Imported {n} entry.", "Imported {n} entries."));
      clearMessageLater(4000);
      refresh();
    }
  }

  const groups = useMemo(() => groupHistory(entries, range), [entries, range]);

  async function handleRemove(entry: HistoryEntry) {
    entriesRef.current = entriesRef.current.filter(
      (e) => !(e.url === entry.url && e.visitedAt === entry.visitedAt),
    );
    setEntries(entriesRef.current);
    await removeHistoryVisit(entry.url, entry.visitedAt);
  }

  async function handleClear() {
    if (!(await dialogs.confirm(t("Clear all browsing history? This can't be undone.")))) return;
    await clearHistory();
    entriesRef.current = [];
    setEntries([]);
    setHasMore(false);
  }

  const textHits = usePageTextHits(query);
  const contentOnlyHits = useMemo(() => {
    const shown = new Set(groups.flatMap((group) => group.entries.map((e) => e.url)));
    return textHits.filter((hit) => !shown.has(hit.url));
  }, [textHits, groups]);

  return (
    <div className={styles.page}>
      {dialogs.dialog}
      <div className={styles.header}>
        <h1 className={styles.title}>{t("History")}</h1>

        <div className={styles.searchPill}>
          <Search size={14} strokeWidth={2.25} className={styles.searchIcon} />
          <input
            className={styles.searchInput}
            type="text"
            spellCheck={false}
            placeholder={t("Search history and page text")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        <button className={styles.clearButton} onClick={() => void handleImport()}>
          <Upload size={13} strokeWidth={2.25} />
          {t("Import")}
        </button>
        <button
          className={styles.clearButton}
          onClick={() => void exportHistory()}
          disabled={entries.length === 0 && !query.trim()}
        >
          <Download size={13} strokeWidth={2.25} />
          {t("Export")}
        </button>
        <button
          className={styles.clearButton}
          onClick={() => void handleClear()}
          disabled={entries.length === 0 && !query.trim()}
        >
          <Trash2 size={13} strokeWidth={2.25} />
          {t("Clear history")}
        </button>
      </div>

      {importMessage && <div className={styles.importMessage}>{importMessage}</div>}

      <div className={styles.toolbar}>
        <span className={styles.toolbarLabel}>{t("Group by")}</span>
        <div className={styles.segmented} role="radiogroup" aria-label={t("Group history by")}>
          {HISTORY_RANGES.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={range === option.value}
              className={
                range === option.value ? `${styles.segment} ${styles.segmentActive}` : styles.segment
              }
              onClick={() => chooseRange(option.value)}
            >
              {t(option.label)}
            </button>
          ))}
        </div>
      </div>

      {loaded && groups.length === 0 && contentOnlyHits.length === 0 && (
        <div className={styles.empty}>
          {query ? t("No matching pages.") : t("No browsing history yet.")}
        </div>
      )}

      <div className={styles.list} data-stagger>
        {groups.map((group) => (
          <section key={group.key} className={styles.group}>
            <div className={styles.groupLabel}>
              {group.label}
              <span className={styles.groupCount}>
                {tn(group.entries.length, "{n} page", "{n} pages")}
              </span>
            </div>
            {group.entries.map((entry, i) => (
              <div key={`${entry.url}-${entry.visitedAt}-${i}`} className={styles.rowWrap}>
                <a className={styles.row} href={safeHref(entry.url)}>
                  <Globe size={14} className={styles.rowIcon} />
                  <span className={styles.rowTitle}>{entry.title || hostOf(entry.url)}</span>
                  <span className={styles.rowUrl} title={entry.url}>{displayUrl(entry.url)}</span>
                  <span className={styles.rowTime}>{timeLabel(entry.visitedAt, range !== "day")}</span>
                </a>
                <button
                  type="button"
                  className={styles.rowRemove}
                  title={t("Remove from history")}
                  aria-label={t("Remove {0} from history, visited {1}", { 0: entry.title || hostOf(entry.url), 1: timeLabel(entry.visitedAt, true) })}
                  onClick={() => void handleRemove(entry)}
                >
                  <X size={14} strokeWidth={2.25} />
                </button>
              </div>
            ))}
          </section>
        ))}

        {contentOnlyHits.length > 0 && (
          <section className={styles.group}>
            <div className={styles.groupLabel}>{t("Found in page text")}</div>
            {contentOnlyHits.map((hit) => (
              <div key={`text-${hit.url}`} className={styles.rowWrap}>
                <a className={styles.row} href={safeHref(hit.url)}>
                  <Globe size={14} className={styles.rowIcon} />
                  <span className={styles.rowTitle}>{hit.title || hostOf(hit.url)}</span>
                  <span className={styles.rowSnippet}>{hit.snippet}</span>
                  <span className={styles.rowTime}>{timeLabel(hit.indexedAt, true)}</span>
                </a>
              </div>
            ))}
          </section>
        )}
      </div>
      <div ref={sentinelRef} aria-hidden="true" style={{ height: 1 }} />
    </div>
  );
}
