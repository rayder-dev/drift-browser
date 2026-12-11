import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { ShieldOff } from "lucide-react";
import { getSettings, hardReload, hideOverlay, resizeOverlay, updateSettings } from "../../lib/ipcApi";
import styles from "../../components/SessionRestore/CloseWindowPrompt.module.css";
import { t } from "../../i18n";

export interface AdblockWallPayload {
  tabId: string;
  host: string;
}

export function AdblockWallPanel({ payload }: { payload: AdblockWallPayload }) {
  const rootRef = useRef<HTMLDivElement>(null);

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

  async function allowSite() {
    const current = (await getSettings()).adblockAllowlist;
    if (!current.includes(payload.host)) await updateSettings({ adblockAllowlist: [...current, payload.host] });
    void hideOverlay();
    void hardReload(payload.tabId);
  }

  return (
    <div ref={rootRef} style={{ padding: 16 }}>
      <div className={styles.card} role="alertdialog" aria-label={payload.host}>
        <div className={styles.title}>
          <ShieldOff className={styles.icon} size={17} strokeWidth={2.4} aria-hidden />
          {payload.host}
        </div>
        <p className={styles.body}>{t("This page asks for the ad blocker to be turned off. Turn it off for this site only? The page will reload.")}</p>
        <div className={styles.actions}>
          <button type="button" className={styles.keep} autoFocus onClick={() => void allowSite()}>
            {t("Turn off for this site")}
          </button>
          <button type="button" className={styles.close} onClick={close}>
            {t("Not now")}
          </button>
        </div>
      </div>
    </div>
  );
}
