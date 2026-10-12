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
} from "../lib/tauriApi";
import { groupHistory, HISTORY_RANGES, HistoryRange } from "./grouping";
import styles from "./HistoryPage.module.css";
import { useDialogs } from "../components/Modal/useDialogs";
import { getUiLanguage, t, tn } from "../i18n";

const RANGE_STORAGE_KEY = "history.range";

/** How many visits are read at a time. History has no length limit, so the
 * page reads it a screenful at a time as it is scrolled, not all at once. */
const PAGE_SIZE = 500;

/** The heading size the page was last left on.
 *
 * Remembered because it is a way of reading the list rather than a one-off
 * question: somebody who thinks in months does so every time they open this,
 * and having to say so again on each visit is the kind of small friction that
 * makes a control feel like it was not meant to be used. */
function storedRange(): HistoryRange {
  try {
    const saved = window.localStorage.getItem(RANGE_STORAGE_KEY);
    if (HISTORY_RANGES.some((r) => r.value === saved)) return saved as HistoryRange;
  } catch {
    // Private-mode window with storage walled off: the default is fine.
  }
  return "day";
}

/** When a visit happened. The time alone only where the group around it is
 * one day; under a week, month or year heading "7:00" said nothing about
 * which day it was, so the date goes in front. */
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

/** `entry.url` for an `<a href>` — or `undefined` for anything that isn't
 * http(s). `import_history` already refuses to store a `javascript:` entry
 * (`url_policy::is_navigable`), but this page also renders history that
 * could in principle arrive by another route (sync), and clicking such a
 * row would execute it in *this* document — the History page, on the app's
 * own origin, with the same unrestricted IPC access every internal page
 * has. Belt and suspenders: a row whose URL isn't navigable this way just
 * isn't a link. */
function safeHref(url: string): string | undefined {
  try {
    return new URL(url).protocol === "javascript:" ? undefined : url;
  } catch {
    return undefined;
  }
}


/** Pages whose stored text matches the query — see src-tauri/src/page_index.
 *
 * Always asked, never gated on a setting read here: with indexing off the
 * index is empty and the answer is an empty list, which is the same thing
 * this would render anyway. One less piece of state to keep in step with
 * Rust, and no window during which the page thinks indexing is off because
 * the setting has not arrived yet.
 *
 * Debounced because it runs per keystroke and each call walks the whole
 * index; 200ms is below the point a person notices a lag and above the rate
 * anybody types. */
function usePageTextHits(query: string): PageTextHit[] {
  const [hits, setHits] = useState<PageTextHit[]>([]);

  useEffect(() => {
    const needle = query.trim();
    let cancelled = false;
    // Both branches run inside the timer rather than clearing synchronously
    // on the way past: state set during an effect body renders twice, and
    // the 200ms is imperceptible for a list that is empty either way.
    const timer = setTimeout(() => {
      // One or two letters match nearly every page, which is noise rather
      // than a result.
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
  const dialogs = useDialogs();

  function chooseRange(next: HistoryRange) {
    setRange(next);
    try {
      window.localStorage.setItem(RANGE_STORAGE_KEY, next);
    } catch {
      // Not being able to remember the choice is no reason not to make it.
    }
  }

  // Whether there is more history past what is listed, and the things the
  // loading below needs to read without being rebuilt on every change.
  const [hasMore, setHasMore] = useState(false);
  const entriesRef = useRef<HistoryEntry[]>([]);
  const queryRef = useRef("");
  const loadingMoreRef = useRef(false);
  // Answers that arrive after a newer question was asked are dropped: a slow
  // search for "a" must not overwrite the list for "ab".
  const requestRef = useRef(0);
  const sentinelRef = useRef<HTMLDivElement>(null);

  function show(result: HistoryEntry[], asked: number) {
    entriesRef.current = result;
    setEntries(result);
    setHasMore(result.length >= asked);
    setLoaded(true);
  }

  /** Reads the list again from the top, as far down as it had been read (and at
   * least a page): what changed may be anywhere in it. The search is the
   * backend's, so it covers all of the history and not only what is listed. */
  function refresh() {
    const asked = Math.max(PAGE_SIZE, entriesRef.current.length);
    const request = ++requestRef.current;
    const needle = queryRef.current.trim();
    void getHistory(needle || undefined, asked, 0).then((result) => {
      if (request === requestRef.current) show(result, asked);
    });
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
    // This page is a tab of its own and outlives the things that change what
    // it lists: clearing browsing data from settings, deleting a suggestion
    // in the address bar, a sync pulling in another device's visits. The
    // backend has always announced all three (see `history-changed` in
    // commands/history.rs, commands/privacy.rs and sync/mod.rs); nothing
    // listened, so an open History page went on showing entries that were
    // already gone — the same live-update every other store's page has.
    const unlisten = listen("history-changed", refresh);
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  // The first page now, and a new first page for each search, a moment after
  // the last key so that typing does not ask for one per letter.
  useEffect(() => {
    queryRef.current = query;
    entriesRef.current = [];
    const timer = setTimeout(refresh, query.trim() ? 200 : 0);
    return () => clearTimeout(timer);
  }, [query]);

  // The next page, when the end of the list comes near the screen.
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
    // Said, not swallowed: a file that could not be read used to leave the
    // page exactly as it was with no word about why.
    const added = await importHistory().catch(() => null);
    if (added === null) {
      setImportMessage(t("Couldn’t read that file."));
      setTimeout(() => setImportMessage(null), 4000);
      return;
    }
    if (added > 0) {
      setImportMessage(tn(added, "Imported {n} entry.", "Imported {n} entries."));
      setTimeout(() => setImportMessage(null), 4000);
      refresh();
    }
  }

  // Already filtered: the search is the backend's (see `refresh`).
  const groups = useMemo(() => groupHistory(entries, range), [entries, range]);

  // Drops one row.
  //
  // The list is updated here rather than by re-fetching: a delete that takes
  // a round trip to show anything invites a second click on a row that is
  // already gone. Matched on the pair, because the same page can appear
  // several times and only this line was asked about.
  async function handleRemove(entry: HistoryEntry) {
    // The count of what is listed stays the count of what the backend would
    // skip for the next page, which is why the row is dropped from it too.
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
  // A page already matched by its title or address is listed above; showing
  // it a second time under "found in page text" reads as a duplicate rather
  // than as extra information.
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
        {/* A radio group rather than buttons: these are four readings of one
            list, only one of which is in effect, and a screen reader should
            hear that as a choice instead of as four separate commands. */}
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
              {/* The count earns its place once the headings are wider than a
                  day: "This year" says nothing about how much is under it. */}
              <span className={styles.groupCount}>
                {tn(group.entries.length, "{n} page", "{n} pages")}
              </span>
            </div>
            {group.entries.map((entry, i) => (
              // The link and its delete button are siblings rather than one
              // inside the other: a button nested in an anchor is a control
              // inside a control, which is invalid markup and leaves the
              // keyboard with two things to land on that look like one.
              <div key={`${entry.url}-${entry.visitedAt}-${i}`} className={styles.rowWrap}>
                <a className={styles.row} href={safeHref(entry.url)}>
                  <Globe size={14} className={styles.rowIcon} />
                  <span className={styles.rowTitle}>{entry.title || hostOf(entry.url)}</span>
                  <span className={styles.rowUrl} title={entry.url}>{displayUrl(entry.url)}</span>
                  <span className={styles.rowTime}>{timeLabel(entry.visitedAt, range !== "day")}</span>
                </a>
                {/* One line, one click, no confirmation: this removes a line
                    from a list, and asking about it every time would cost
                    more than the mistake. */}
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
                  {/* The snippet takes the slot the URL has on ordinary
                      rows: here the matching words are the reason the row
                      exists, and the address says less than they do. */}
                  <span className={styles.rowSnippet}>{hit.snippet}</span>
                  <span className={styles.rowTime}>{timeLabel(hit.indexedAt, true)}</span>
                </a>
              </div>
            ))}
          </section>
        )}
      </div>
      {/* Where the next page is read from: when this comes near the screen. */}
      <div ref={sentinelRef} aria-hidden="true" style={{ height: 1 }} />
    </div>
  );
}
