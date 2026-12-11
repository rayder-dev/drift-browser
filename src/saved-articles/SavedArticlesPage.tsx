import { useEffect, useMemo, useRef, useState } from "react";
import { BookmarkX, ExternalLink, Library, Search } from "lucide-react";
import { useTheme } from "../hooks/useTheme";
import { useSavedArticles } from "../lib/savedArticles";
import { removeSavedArticle, SavedArticle, updateSavedArticleNote } from "../lib/ipcApi";
import { renderBlocks } from "../components/ReadingPanel/renderBlocks";
import { useResetOnChange } from "../hooks/useResetOnChange";
import { searchArticles } from "../lib/articleSearch";
import styles from "./SavedArticlesPage.module.css";
import { getUiLanguage, t } from "../i18n";

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString(getUiLanguage(), { year: "numeric", month: "short", day: "numeric" });
}

const NOTE_SAVE_DEBOUNCE_MS = 600;

export function SavedArticlesPage() {
  useTheme();

  const articles = useSavedArticles();
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");

  const matches = useMemo(() => searchArticles(articles, query), [articles, query]);
  const filtered = useMemo(() => matches.map((m) => m.article), [matches]);
  const snippetFor = useMemo(
    () => new Map(matches.filter((m) => m.snippet).map((m) => [m.article.id, m.snippet!])),
    [matches],
  );

  const selected = articles.find((a) => a.id === selectedId) ?? filtered[0] ?? null;

  const [lastSaved, setLastSaved] = useState<{ id: string; note: string } | null>(null);
  useResetOnChange(selected?.id ?? "", () => setNoteDraft(selected?.note ?? ""));
  useResetOnChange(`${selected?.id ?? ""}\u0000${selected?.note ?? ""}`, () => {
    const ownEcho = selected && lastSaved?.id === selected.id && lastSaved.note === selected.note;
    if (!ownEcho) setNoteDraft(selected?.note ?? "");
  });

  const pendingNoteSaveRef = useRef<{ id: string; note: string } | null>(null);

  useEffect(() => {
    if (!selected) return;
    if (noteDraft === selected.note) {
      pendingNoteSaveRef.current = null;
      return;
    }
    pendingNoteSaveRef.current = { id: selected.id, note: noteDraft };
    const timer = setTimeout(() => {
      pendingNoteSaveRef.current = null;
      setLastSaved({ id: selected.id, note: noteDraft });
      void updateSavedArticleNote(selected.id, noteDraft);
    }, NOTE_SAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteDraft]);

  useEffect(() => {
    return () => {
      const pending = pendingNoteSaveRef.current;
      if (pending) {
        pendingNoteSaveRef.current = null;
        void updateSavedArticleNote(pending.id, pending.note);
      }
    };
  }, [selected?.id]);

  function handleRemove(a: SavedArticle) {
    void removeSavedArticle(a.id);
    if (selectedId === a.id) setSelectedId(null);
  }

  return (
    <div className={styles.page}>
      <div className={styles.sidebar}>
        <div className={styles.sidebarHeader}>
          <h1 className={styles.title}>
            <Library size={16} strokeWidth={2.25} />
            {t("Saved Articles")}
          </h1>
          <div className={styles.searchPill}>
            <Search size={13} strokeWidth={2.25} className={styles.searchIcon} />
            <input
              className={styles.searchInput}
              type="text"
              spellCheck={false}
              placeholder={t("Search titles and text")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>

        {articles.length === 0 && (
          <div className={styles.empty}>
            {t("No saved articles yet – open Reading Mode on an article and click the bookmark icon to save it for offline reading.")}
          </div>
        )}
        {articles.length > 0 && filtered.length === 0 && (
          <div className={styles.empty}>
            {t("No matching articles – titles, notes, addresses and the text of every saved article were searched.")}
          </div>
        )}

        <div className={styles.list}>
          {filtered.map((a) => (
            <button
              key={a.id}
              className={
                selected?.id === a.id ? `${styles.row} ${styles.rowSelected}` : styles.row
              }
              onClick={() => setSelectedId(a.id)}
            >
              <div className={styles.rowText}>
                <span className={styles.rowTitle}>{a.title || hostOf(a.url)}</span>
                <span className={styles.rowMeta}>
                  {a.siteName || hostOf(a.url)} · {formatDate(a.savedAt)}
                </span>
                {snippetFor.has(a.id) && (
                  <span className={styles.rowSnippet}>{snippetFor.get(a.id)}</span>
                )}
              </div>
              <span
                className={styles.remove}
                role="button"
                tabIndex={0}
                title={t("Remove")}
                aria-label={t("Remove {0}", { 0: a.title })}
                onClick={(e) => {
                  e.stopPropagation();
                  handleRemove(a);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    e.stopPropagation();
                    handleRemove(a);
                  }
                }}
              >
                <BookmarkX size={14} strokeWidth={2.25} />
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className={styles.detail}>
        {!selected && (
          <div className={styles.detailEmpty}>{t("Select a saved article to read it offline.")}</div>
        )}
        {selected && (
          <>
            <div className={styles.detailHeader}>
              <div>
                {selected.siteName && <div className={styles.siteName}>{selected.siteName}</div>}
                <h2 className={styles.docTitle}>{selected.title}</h2>
                <div className={styles.savedAt}>{t("Saved")}{" "}{formatDate(selected.savedAt)}</div>
              </div>
              <a
                className={styles.openLink}
                href={/^https?:\/\//i.test(selected.url) ? selected.url : undefined}
                title={t("Open the live page (may have changed since this was saved)")}
              >
                <ExternalLink size={13} strokeWidth={2.25} />
                {t("Open live page")}
              </a>
            </div>

            <textarea
              className={styles.noteBox}
              placeholder={t("Add a note…")}
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
            />

            <article className={styles.article}>{renderBlocks(selected.blocks)}</article>
          </>
        )}
      </div>
    </div>
  );
}
