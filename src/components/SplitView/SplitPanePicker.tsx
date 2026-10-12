import { TabInfo } from "../../lib/tauriApi";
import { Favicon } from "../TabCard/Favicon";
import styles from "./SplitPanePicker.module.css";
import { t, tabTitle } from "../../i18n";

interface SplitPanePickerProps {
  tabs: TabInfo[];
  usedTabIds: (string | null)[];
  onPick: (tabId: string) => void;
}

// Rendered directly in chrome over an unassigned split-view pane's rect —
// nothing covers that area (no content webview is positioned there until a
// tab is picked), so this is plain in-place chrome HTML, no overlay-webview
// trick needed. See lib/splitView.ts.
export function SplitPanePicker({ tabs, usedTabIds, onPick }: SplitPanePickerProps) {
  const available = tabs.filter((t) => !usedTabIds.includes(t.id));

  return (
    <div className={styles.picker}>
      <div className={styles.hint}>{t("Choose a tab for this pane")}</div>
      {available.length === 0 ? (
        <div className={styles.empty}>{t("No other open tabs")}</div>
      ) : (
        <div className={styles.list}>
          {available.map((tab) => (
            <button key={tab.id} className={styles.option} onClick={() => onPick(tab.id)}>
              <Favicon url={tab.url} size={14} incognito={tab.incognito} />
              <span className={styles.optionLabel}>{tabTitle(tab) || t("New Tab")}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
