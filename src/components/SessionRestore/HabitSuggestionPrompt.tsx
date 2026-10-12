import { useEffect } from "react";
import { createPortal } from "react-dom";
import { Sunrise, X } from "lucide-react";
import { useTabSystem } from "../../state/useTabSystem";
import { domainOf } from "../../lib/url";
// Reused rather than duplicated: this is the same "startup offer" shape as
// SessionRestorePrompt (overlay/panel/header/tabList/actions), just for a
// different offer — see that component for the class-by-class rundown.
import styles from "./SessionRestorePrompt.module.css";
import { t, tn } from "../../i18n";

/**
 * Startup offer to reopen sites `lib/habitMemory.ts` found a repeated
 * around-this-time-of-day pattern for. Purely a local history aggregation —
 * nothing is sent anywhere, and nothing opens unless the user says so, same
 * "ask first" contract as SessionRestorePrompt.
 */
export function HabitSuggestionPrompt() {
  const { pendingHabitSites, openHabitSites, dismissHabitSites } = useTabSystem();

  useEffect(() => {
    if (!pendingHabitSites) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") dismissHabitSites();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pendingHabitSites, dismissHabitSites]);

  if (!pendingHabitSites) return null;

  const sites = pendingHabitSites;
  // Whole sentences, not an English phrase dropped between two translated
  // halves: Russian read "Обычно вы посещаете these 3 sites примерно в это
  // время", with "Открыть them" on the button.
  const subtitle =
    sites.length === 1
      ? t("You tend to visit this site around this time.")
      : tn(
          sites.length,
          "You tend to visit these {n} sites around this time.",
          "You tend to visit these {n} sites around this time.",
        );

  return createPortal(
    <div className={styles.overlay}>
      <div className={styles.panel} role="dialog" aria-modal="true" aria-labelledby="habit-suggestion-title">
        <div className={styles.header}>
          <span className={styles.icon}>
            <Sunrise size={16} strokeWidth={2.25} />
          </span>
          <div className={styles.headerText}>
            <h2 className={styles.title} id="habit-suggestion-title">
              {t("Open your usual tabs?")}
            </h2>
            <p className={styles.subtitle}>{subtitle}</p>
          </div>
          <button className={styles.closeButton} onClick={dismissHabitSites} title={t("Not now (Esc)")}>
            <X size={16} />
          </button>
        </div>

        <ul className={styles.tabList}>
          {sites.map((site) => (
            <li className={styles.tabRow} key={site.url}>
              <span className={styles.tabTitle}>{site.title || domainOf(site.url)}</span>
              <span className={styles.tabDomain}>{domainOf(site.url)}</span>
            </li>
          ))}
        </ul>

        <div className={styles.actions}>
          <button className={styles.secondary} onClick={dismissHabitSites}>
            {t("Not now")}
          </button>
          <button className={styles.primary} onClick={openHabitSites} autoFocus>
            {sites.length === 1 ? t("Open it") : t("Open them")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
