import { useEffect } from "react";
import { createPortal } from "react-dom";
import { History, X } from "lucide-react";
import { useTabSystem } from "../../state/useTabSystem";
import { domainOf } from "../../lib/url";
import { NEW_TAB_URL } from "../../lib/tauriApi";
import styles from "./SessionRestorePrompt.module.css";
import { t, tabTitle, tn } from "../../i18n";

// How many saved tabs to name before collapsing the rest into "+N more".
const PREVIEW_COUNT = 4;

function labelFor(tab: { url: string; title: string }): string {
  if (tab.url === NEW_TAB_URL) return t("New Tab");
  if (tab.title.trim()) return tabTitle(tab);
  return domainOf(tab.url);
}

/**
 * Whether showing `domain` next to `title` would just repeat it.
 *
 * A tab's stored title is only a real page title if the page happened to
 * fire `DocumentTitleChanged` before it was saved; otherwise Rust records
 * the hostname itself (`hostname_or_url` in commands/tabs.rs). That made
 * most rows read "www.youtube.com — youtube.com", the same string twice,
 * differing only by a `www.` prefix. The domain is worth showing only when
 * the title is genuinely something else.
 */
function domainIsRedundant(title: string, domain: string): boolean {
  const normalized = title.trim().toLowerCase().replace(/^www\./, "");
  return normalized === domain.trim().toLowerCase();
}

/**
 * Startup offer to reopen the previous run's tabs.
 *
 * The session used to be restored silently, which gave no way to say "not
 * this time" and no way to undo it afterwards. This asks first and lists
 * what would open, so the choice is informed. Declining is non-destructive:
 * the saved session is left on disk and simply replaced by this run's own
 * snapshot when the window closes.
 */
export function SessionRestorePrompt() {
  const { pendingSession, restorePendingSession, dismissPendingSession } = useTabSystem();

  // Esc declines, matching every other dismissible surface in the app.
  useEffect(() => {
    if (!pendingSession) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") dismissPendingSession();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pendingSession, dismissPendingSession]);

  if (!pendingSession) return null;

  const tabs = pendingSession.tabs;
  const preview = tabs.slice(0, PREVIEW_COUNT);
  const remaining = tabs.length - preview.length;
  const countLabel = tn(tabs.length, "{n} tab", "{n} tabs");

  return createPortal(
    // The backdrop is decoration, not a control: `role="presentation"` says
    // so, and Esc (handled above) is the keyboard equivalent of clicking it.
    // Dismissal is gated on the click actually landing on the backdrop
    // rather than bubbling up from the panel — the panel used to stop
    // propagation itself, which meant hanging a click handler on the dialog
    // element purely to cancel a parent's.
    <div
      className={styles.overlay}
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) dismissPendingSession();
      }}
    >
      <div className={styles.panel} role="dialog" aria-modal="true" aria-labelledby="session-restore-title">
        <div className={styles.header}>
          <span className={styles.icon}>
            <History size={16} strokeWidth={2.25} />
          </span>
          <div className={styles.headerText}>
            <h2 className={styles.title} id="session-restore-title">
              {t("Restore previous session?")}
            </h2>
            <p className={styles.subtitle}>{countLabel}{" "}{t("from when you last closed Drift.")}</p>
          </div>
          <button className={styles.closeButton} onClick={dismissPendingSession} title={t("Not now (Esc)")}>
            <X size={16} />
          </button>
        </div>

        <ul className={styles.tabList}>
          {preview.map((tab, i) => {
            const title = labelFor(tab);
            const domain = domainOf(tab.url);
            return (
              <li className={styles.tabRow} key={i}>
                <span className={styles.tabTitle}>{title}</span>
                {!domainIsRedundant(title, domain) && (
                  <span className={styles.tabDomain}>{domain}</span>
                )}
              </li>
            );
          })}
          {remaining > 0 && <li className={styles.more}>{t("+{0} more", { 0: remaining })}</li>}
        </ul>

        <div className={styles.actions}>
          <button className={styles.secondary} onClick={dismissPendingSession}>
            {t("Not now")}
          </button>
          <button className={styles.primary} onClick={() => void restorePendingSession()} autoFocus>
            {tn(tabs.length, "Restore {n} tab", "Restore {n} tabs")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
