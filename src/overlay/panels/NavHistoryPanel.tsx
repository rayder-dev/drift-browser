import { Globe, History } from "lucide-react";
import { emitTo } from "@ipc/event";
import { HISTORY_URL, hideOverlay } from "../../lib/ipcApi";
import styles from "../../components/Toolbar/OverflowMenu.module.css";

import { t } from "../../i18n";
import { windowLabel } from "../../lib/windowLabel";

export interface NavHistoryEntry {
  id: number;
  title: string;
  url: string;
}

export interface NavHistoryPayload {
  tabId: string;
  entries: NavHistoryEntry[];
}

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
