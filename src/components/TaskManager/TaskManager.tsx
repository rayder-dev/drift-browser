import { useState } from "react";
import { Activity, X } from "lucide-react";
import { ModalShell } from "../Modal/ModalShell";
import { MODAL_LAYER } from "../Modal/modalLayers";
import { Favicon } from "../TabCard/Favicon";
import { useTabSystem } from "../../state/useTabSystem";
import { formatBytes, useAllTabMemory } from "../../lib/memoryService";
import { endTabProcess } from "../../lib/tauriApi";
import styles from "./TaskManager.module.css";

import { fixed1, t, tabTitle } from "../../i18n";

/**
 * Shift+Esc: what each tab costs — memory and processor — and a way to end
 * the one that is running away, as in Chrome's task manager. Ending a tab's
 * process leaves the tab in place with the browser's crash page on it,
 * from where it loads again.
 */
export function TaskManager({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { tabs, activeTabId, tabFavicons, selectTab } = useTabSystem();
  const memory = useAllTabMemory(open);
  const [selected, setSelected] = useState<string | null>(null);
  const [ending, setEnding] = useState(false);

  const rows = tabs
    .map((tab) => ({ tab, sample: memory.get(tab.id) ?? null }))
    .sort((a, b) => (b.sample?.bytes ?? -1) - (a.sample?.bytes ?? -1));
  // Only a tab that still has a process can be ended.
  const current = selected && rows.some((row) => row.tab.id === selected && row.sample) ? selected : null;

  async function end(id: string) {
    setEnding(true);
    try {
      await endTabProcess(id);
    } catch {
      // Already gone, or put to sleep between the sample and the click: the
      // next sample shows which.
    } finally {
      setEnding(false);
    }
  }

  function show(id: string) {
    void selectTab(id);
    onClose();
  }

  return (
    <ModalShell open={open} onClose={onClose} label={t("Task manager")} layer={MODAL_LAYER.confirm} className={styles.card}>
      <div className={styles.header}>
        <Activity size={17} strokeWidth={2.4} className={styles.icon} aria-hidden />
        <span className={styles.title}>{t("Task manager")}</span>
        <button type="button" className={styles.close} onClick={onClose} aria-label={t("Close")}>
          <X size={15} strokeWidth={2.25} />
        </button>
      </div>

      <div className={styles.table} role="grid" aria-label={t("Task manager")}>
        <div className={`${styles.row} ${styles.head}`} role="row">
          <span role="columnheader">{t("Tab")}</span>
          <span role="columnheader" className={styles.num}>
            {t("Memory")}
          </span>
          <span role="columnheader" className={styles.num}>
            {t("CPU")}
          </span>
        </div>
        <div className={styles.body}>
          {rows.map(({ tab, sample }) => (
            <div
              key={tab.id}
              role="row"
              tabIndex={0}
              aria-selected={current === tab.id}
              className={current === tab.id ? `${styles.row} ${styles.selected}` : styles.row}
              onClick={() => setSelected(tab.id)}
              onDoubleClick={() => show(tab.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter") show(tab.id);
                else if (e.key === " ") {
                  e.preventDefault();
                  setSelected(tab.id);
                }
              }}
            >
              <span className={styles.name} role="gridcell">
                <Favicon url={tab.url} incognito={tab.incognito} iconUrl={tabFavicons.get(tab.id)} />
                <span className={styles.label}>{tabTitle(tab) || t("New Tab")}</span>
                {tab.id === activeTabId && <span className={styles.badge}>{t("current")}</span>}
              </span>
              <span className={styles.num} role="gridcell">
                {sample ? (
                  <>
                    {formatBytes(sample.bytes)}
                    {sample.shared && (
                      <span className={styles.shared} title={t("Shared with other tabs from the same site")}>
                        *
                      </span>
                    )}
                  </>
                ) : (
                  <span className={styles.muted}>{t("Asleep")}</span>
                )}
              </span>
              <span className={styles.num} role="gridcell">
                {sample?.cpuPercent != null ? `${fixed1(sample.cpuPercent)}%` : "–"}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className={styles.footer}>
        <span className={styles.muted}>
          {rows.some((row) => row.sample?.shared)
            ? `* ${t("Shared with other tabs from the same site")}`
            : t("Double-click a tab to switch to it")}
        </span>
        <button
          type="button"
          className={styles.end}
          disabled={!current || ending}
          onClick={() => current && void end(current)}
        >
          {t("End process")}
        </button>
      </div>
    </ModalShell>
  );
}
