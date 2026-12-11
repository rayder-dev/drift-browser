import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { emitTo } from "@ipc/event";
import { TriangleAlert } from "lucide-react";
import { hideOverlay, resizeOverlay } from "../../lib/ipcApi";
import { windowLabel } from "../../lib/windowLabel";
import styles from "../../components/SessionRestore/CloseWindowPrompt.module.css";
import { t, tn } from "../../i18n";

export interface CloseWindowPayload {
  tabCount: number;
}

export function CloseWindowPanel({ payload }: { payload: CloseWindowPayload }) {
  const rootRef = useRef<HTMLDivElement>(null);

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
