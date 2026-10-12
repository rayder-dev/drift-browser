import { useEffect, useState } from "react";
import { BookmarkCheck, BookmarkPlus, BookOpen, Minus, Plus, X } from "lucide-react";
import { isArticleSaved, ReadingModeContent, saveArticle } from "../../lib/tauriApi";
import { useResetOnChange } from "../../hooks/useResetOnChange";
import { renderBlocks } from "./renderBlocks";
import styles from "./ReadingPanel.module.css";
import { t } from "../../i18n";

interface ReadingPanelProps {
  open: boolean;
  loading: boolean;
  content: ReadingModeContent | null;
  /** The tab's own URL — not part of `content` (reader_mode.rs's extraction
   * has no reason to know it), but `saveArticle` needs it as the saved
   * snapshot's key. */
  url?: string;
  width: number;
  height: number;
  fontScale: number;
  onFontScaleChange: (scale: number) => void;
  onClose: () => void;
}

const MIN_FONT_SCALE = 0.8;
const MAX_FONT_SCALE = 1.6;
const FONT_SCALE_STEP = 0.1;


// A genuine side-by-side reading pane, unlike ShortcutsPanel's floating
// portal modal — App.tsx reserves READING_PANEL_WIDTH_PX of the content area on
// the Rust side (see open_reading_mode/close_reading_mode) and renders this
// directly into that reclaimed strip, so it sits beside the page rather
// than over it.
export function ReadingPanel({
  open,
  loading,
  content,
  url,
  width,
  height,
  fontScale,
  onFontScaleChange,
  onClose,
}: ReadingPanelProps) {
  const [saved, setSaved] = useState(false);

  // Re-checks whenever the panel starts showing a different page's content
  // (or the panel closes/reopens on the same one) rather than only once on
  // mount — ReadingPanel stays mounted across tab switches (App.tsx always
  // renders it, gated by `open`), so a stale `saved` flag from the
  // previously viewed article would otherwise leak into the next one.
  // Closed, or showing something else, means the flag from last time is not
  // an answer about this one.
  useResetOnChange(open && url ? url : null, () => setSaved(false));

  useEffect(() => {
    if (!open || !url) return;
    let cancelled = false;
    void isArticleSaved(url).then((v) => {
      if (!cancelled) setSaved(v);
    });
    return () => {
      cancelled = true;
    };
  }, [open, url]);

  if (!open) return null;

  function handleSave() {
    if (!url || !content) return;
    void saveArticle(url, content.title, content.siteName, content.blocks).then(() => setSaved(true));
  }

  return (
    <div className={styles.panel} style={{ width, height }}>
      <div className={styles.header}>
        <span className={styles.title}>
          <BookOpen size={14} strokeWidth={2.25} />
          {t("Reading mode")}
        </span>
        <div className={styles.headerActions}>
          {content && content.blocks.length > 0 && (
            <button
              className={styles.iconButton}
              title={saved ? t("Saved for offline reading") : t("Save article for offline reading")}
              disabled={saved}
              onClick={handleSave}
            >
              {saved ? (
                <BookmarkCheck size={14} strokeWidth={2.25} />
              ) : (
                <BookmarkPlus size={14} strokeWidth={2.25} />
              )}
            </button>
          )}
          <button
            className={styles.iconButton}
            title={t("Decrease text size")}
            disabled={fontScale <= MIN_FONT_SCALE}
            onClick={() => onFontScaleChange(Math.max(MIN_FONT_SCALE, fontScale - FONT_SCALE_STEP))}
          >
            <Minus size={13} strokeWidth={2.25} />
          </button>
          <button
            className={styles.iconButton}
            title={t("Increase text size")}
            disabled={fontScale >= MAX_FONT_SCALE}
            onClick={() => onFontScaleChange(Math.min(MAX_FONT_SCALE, fontScale + FONT_SCALE_STEP))}
          >
            <Plus size={13} strokeWidth={2.25} />
          </button>
          <button className={styles.iconButton} title={t("Close reading mode")} onClick={onClose}>
            <X size={15} strokeWidth={2.25} />
          </button>
        </div>
      </div>
      <div className={styles.body} style={{ fontSize: 16 * fontScale }}>
        {loading && <div className={styles.status}>{t("Extracting article…")}</div>}
        {!loading && (!content || content.blocks.length === 0) && (
          <div className={styles.status}>{t("Couldn't find readable content on this page.")}</div>
        )}
        {!loading && content && content.blocks.length > 0 && (
          <article>
            {content.siteName && <div className={styles.siteName}>{content.siteName}</div>}
            <h1 className={styles.docTitle}>{content.title}</h1>
            {renderBlocks(content.blocks)}
          </article>
        )}
      </div>
    </div>
  );
}
