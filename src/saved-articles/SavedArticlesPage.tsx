import { useEffect, useMemo, useRef, useState } from "react";
import { BookmarkX, ExternalLink, Library, Search } from "lucide-react";
import { useTheme } from "../hooks/useTheme";
import { useSavedArticles } from "../lib/savedArticles";
import { removeSavedArticle, SavedArticle, updateSavedArticleNote } from "../lib/tauriApi";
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

// The note field auto-saves on blur/debounce rather than needing an
// explicit "Save note" button — matches how the rest of this app persists
// settings/state, and a note is low-stakes enough (unlike, say, an
// annotation anchored to page content) that losing the "did I save this"
// question entirely is worth more than a save button would add.
const NOTE_SAVE_DEBOUNCE_MS = 600;

export function SavedArticlesPage() {
  useTheme();

  const articles = useSavedArticles();
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");

  // Searches the article text too, not just its title/URL/note — see
  // lib/articleSearch.ts. An empty query passes the list through in the
  // most-recently-saved order `useSavedArticles` already returns.
  const matches = useMemo(() => searchArticles(articles, query), [articles, query]);
  const filtered = useMemo(() => matches.map((m) => m.article), [matches]);
  const snippetFor = useMemo(
    () => new Map(matches.filter((m) => m.snippet).map((m) => [m.article.id, m.snippet!])),
    [matches],
  );

  const selected = articles.find((a) => a.id === selectedId) ?? filtered[0] ?? null;

  // Keyed on the article *and* its stored note: switching articles loads the
  // other one's note, and a note saved elsewhere replaces the draft it came
  // from. Both during render, so no other article's words are ever painted in
  // this one's box.
  //
  // Except the echo of this box's own save. The stored note comes back as
  // what was saved, and anything typed while that save was on its way was
  // overwritten by it — the last few letters vanished and the caret jumped
  // to the end.
  const [lastSaved, setLastSaved] = useState<{ id: string; note: string } | null>(null);
  useResetOnChange(selected?.id ?? "", () => setNoteDraft(selected?.note ?? ""));
  useResetOnChange(`${selected?.id ?? ""}\u0000${selected?.note ?? ""}`, () => {
    const ownEcho = selected && lastSaved?.id === selected.id && lastSaved.note === selected.note;
    if (!ownEcho) setNoteDraft(selected?.note ?? "");
  });

  // What the debounce effect below currently owes a save for. Read only by
  // the flush effect after it, so a pending edit is never silently dropped
  // when the user switches articles inside the debounce window — see there.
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
    // Only clears the timer — does not flush. This cleanup also runs on
    // every keystroke (each one changes `noteDraft`), and flushing here
    // would save on every keystroke instead of debouncing. The flush effect
    // below, keyed on the article rather than the draft, is what catches
    // the case this would otherwise miss.
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteDraft]);

  useEffect(() => {
    // Runs only when `selected` changes identity (switching articles) or on
    // unmount — never on a keystroke, since typing doesn't change which
    // article is selected. Whatever the debounce effect above left owing at
    // that moment — an edit made less than `NOTE_SAVE_DEBOUNCE_MS` ago, whose
    // timer is about to be cancelled by that effect's own cleanup — gets
    // sent now instead of discarded. Previously, switching articles quickly
    // enough silently dropped whatever had just been typed into the note box.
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
                {/* Only present when the match was in the body — for a
                    title hit the matching text is already on the row above,
                    and repeating it says nothing. */}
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
                // A `span[role=button]` (it sits inside the row's own
                // `<button>`, so it can't be one itself) gets no keyboard
                // activation for free — without this it was focusable via
                // `tabIndex` but impossible to actually press.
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
                href={selected.url}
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
