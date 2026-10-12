import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { Info } from "lucide-react";
import { hideOverlay, resizeOverlay } from "../../lib/tauriApi";
import styles from "../../components/SessionRestore/CloseWindowPrompt.module.css";
import { t } from "../../i18n";

export interface NoticePayload {
  title: string;
  message: string;
}

/**
 * A short notice with one button – "this could not be done, and why" – drawn by
 * the browser itself, over the page, in the same card as the question asked
 * when a window with several tabs is closed.
 *
 * Failures used to end in a rejected promise nobody read: a private window the
 * system's web components were too old for simply did not open, and nothing said
 * why. Here the reason is on screen, in the browser's own words and language.
 */
export function NoticePanel({ payload }: { payload: NoticePayload }) {
  const rootRef = useRef<HTMLDivElement>(null);

  // Sized before this renders, from a guess at how many lines the sentence
  // takes; follows the real height, which differs by language.
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const fit = () => void resizeOverlay(window.innerWidth, Math.ceil(el.scrollHeight));
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const close = useCallback(() => void hideOverlay(), []);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") close();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [close]);

  return (
    <div ref={rootRef} style={{ padding: 16 }}>
      <div className={styles.card} role="alertdialog" aria-label={payload.title}>
        <div className={styles.title}>
          <Info className={styles.icon} size={17} strokeWidth={2.4} aria-hidden />
          {payload.title}
        </div>
        <p className={styles.body}>{payload.message}</p>
        <div className={styles.actions}>
          <button type="button" className={styles.keep} autoFocus onClick={close}>
            {t("OK")}
          </button>
        </div>
      </div>
    </div>
  );
}
