import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { emitTo } from "@tauri-apps/api/event";
import { TriangleAlert } from "lucide-react";
import { hideOverlay, resizeOverlay } from "../../lib/tauriApi";
import { windowLabel } from "../../lib/windowLabel";
import styles from "../../components/SessionRestore/CloseWindowPrompt.module.css";
import { t, tn } from "../../i18n";

export interface CloseWindowPayload {
  /** How many tabs would go with the window. */
  tabCount: number;
}

/**
 * "You have N tabs open — really close?", asked from the overlay.
 *
 * It used to be a dialog in the browser's own window, and a dialog there
 * needs the page behind it out of the way: the page is a native webview that
 * paints over anything the chrome draws, so while the question was up the
 * page was hidden and a still picture of it stood in. Whatever was playing
 * stopped on the spot, which is the wrong thing to do to someone who has not
 * yet decided to leave. The overlay is its own window above the page, so the
 * page stays live underneath it.
 *
 * The answer goes back to the browser window as an event; closing the panel
 * any other way (a click on the page, Escape) is "keep browsing", which the
 * window works out for itself when the overlay goes away.
 */
export function CloseWindowPanel({ payload }: { payload: CloseWindowPayload }) {
  const rootRef = useRef<HTMLDivElement>(null);

  // The window is sized before this renders, from a guess at how many lines
  // the sentence takes; it follows the real height, which differs by language.
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const fit = () => void resizeOverlay(window.innerWidth, Math.ceil(el.scrollHeight));
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const answer = useCallback((confirmed: boolean) => {
    void emitTo(windowLabel(), "close-window-answer", { confirmed });
    void hideOverlay();
  }, []);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") answer(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [answer]);

  return (
    <div ref={rootRef} style={{ padding: 16 }}>
      <div className={styles.card} role="alertdialog" aria-label={t("Close this window?")}>
        <div className={styles.title}>
          <TriangleAlert className={styles.icon} size={17} strokeWidth={2.4} aria-hidden />
          {t("Close this window?")}
        </div>
        <p className={styles.body}>
          <span className={styles.count}>{tn(payload.tabCount, "{n} tab", "{n} tabs")}</span>{" "}
          {t("are open. Closing the window closes all of them – they’ll be offered back the next time Drift starts.")}
        </p>
        <div className={styles.actions}>
          {/* First in the DOM, so Enter answers "no". */}
          <button type="button" className={styles.keep} autoFocus onClick={() => answer(false)}>
            {t("Keep browsing")}
          </button>
          <button type="button" className={styles.close} onClick={() => answer(true)}>
            {t("Close all tabs")}
          </button>
        </div>
      </div>
    </div>
  );
}
