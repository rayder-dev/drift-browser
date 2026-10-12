import { Globe, History } from "lucide-react";
import { emitTo } from "@tauri-apps/api/event";
import { HISTORY_URL, hideOverlay } from "../../lib/tauriApi";
import styles from "../../components/Toolbar/OverflowMenu.module.css";

import { t } from "../../i18n";
import { windowLabel } from "../../lib/windowLabel";

export interface NavHistoryEntry {
  /** The engine's id for the entry (CDP `NavigationEntry.id`). */
  id: number;
  title: string;
  url: string;
}

/** The pages behind the back or forward button, nearest first. */
export interface NavHistoryPayload {
  tabId: string;
  entries: NavHistoryEntry[];
}

/**
 * The list a right-click (or a long press) on Back or Forward opens, as in
 * every browser: each page that button would step through, so going back
 * five pages is one click instead of five.
 */
export function NavHistoryPanel({ payload }: { payload: NavHistoryPayload }) {
  return (
    <div className={styles.menu} role="menu" style={{ position: "static", inset: "auto", width: "100%", height: "auto" }}>
      {payload.entries.map((entry) => (
        <button
          key={entry.id}
          className={styles.item}
          role="menuitem"
          title={entry.url}
          onClick={() => {
            void hideOverlay();
            void emitTo(windowLabel(), "nav-history-go", { tabId: payload.tabId, entryId: entry.id });
          }}
        >
          <Globe size={14} strokeWidth={2.25} />
          <span className={styles.itemLabel} style={{ maxWidth: 320 }}>
            {entry.title || entry.url}
          </span>
        </button>
      ))}
      <div className={styles.divider} />
      <button
        className={styles.item}
        role="menuitem"
        onClick={() => {
          void hideOverlay();
          void emitTo(windowLabel(), "open-new-tab", { url: HISTORY_URL });
        }}
      >
        <History size={14} strokeWidth={2.25} />
        {t("Show full history")}
      </button>
    </div>
  );
}
