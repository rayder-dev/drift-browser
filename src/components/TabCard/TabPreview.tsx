import { Gauge } from "lucide-react";
import { TabInfo } from "../../lib/tauriApi";
import { useThumbnail } from "../../lib/thumbnailService";
import { formatBytes, useTabMemory } from "../../lib/memoryService";
import { domainOf } from "../../lib/url";
import { useTabSystem } from "../../state/useTabSystem";
import { Favicon } from "./Favicon";
import styles from "./TabPreview.module.css";
import { t, tabTitle } from "../../i18n";

interface TabPreviewProps {
  tab: TabInfo;
  loading: boolean;
  /** Whether this preview is the one actually on screen. It stays mounted
   * once opened — hidden by CSS so it can animate out — so "mounted" is not
   * an answer to "is anyone looking at it", and the polling below needs the
   * real one. */
  visible: boolean;
}

export function TabPreview({ tab, loading, visible }: TabPreviewProps) {
  const { settings, throttledTabIds, releaseThrottle } = useTabSystem();
  const thumbnail = useThumbnail(tab.id);
  // Sampling walks every renderer process, so it runs only while the figure
  // is both switched on and actually visible.
  const memory = useTabMemory(tab.id, settings.showMemoryUsage && visible);
  // 0 unless the budget sweep is holding this tab below full speed.
  const throttleLevel = throttledTabIds.get(tab.id) ?? 0;

  return (
    <div className={styles.card} data-visible={visible}>
      <div className={styles.thumbnailFrame}>
        {thumbnail ? (
          <img
            className={styles.thumbnail}
            src={thumbnail.dataUrl}
            alt=""
            data-loaded="true"
          />
        ) : (
          // No capture yet (a page that has not painted, or the browser's
          // own pages, which are never captured): the page's icon, large,
          // instead of an empty dark rectangle that looked like a failure.
          <div className={styles.thumbnailPlaceholder}>
            <Favicon url={tab.url} size={34} incognito={tab.incognito} />
          </div>
        )}
        {loading && (
          <div className={styles.loadingBar}>
            <div className={styles.loadingBarFill} />
          </div>
        )}
      </div>

      <div className={styles.meta}>
        <Favicon url={tab.url} size={16} incognito={tab.incognito} />
        <div className={styles.metaText}>
          <div className={styles.title}>{tabTitle(tab) || t("New Tab")}</div>
          {settings.showUrlInPreview && (
            <div className={styles.domain}>{domainOf(tab.url)}</div>
          )}
        </div>
      </div>

      {throttleLevel > 0 && (
        // Why this tab is quiet, and how to take it back — a page that has
        // been slowed down looks exactly like a page that is broken unless
        // something says which it is.
        <div className={styles.throttleRow}>
          <Gauge size={13} className={styles.throttleIcon} />
          <span className={styles.throttleText}>
            {throttleLevel > 1 ? t("Throttled hard") : t("Throttled")}
          </span>
          <button
            type="button"
            className={styles.throttleButton}
            title={t("Run this tab at full speed until it goes over budget again")}
            onClick={(e) => {
              e.stopPropagation();
              releaseThrottle(tab.id);
            }}
          >
            {t("Resume")}
          </button>
        </div>
      )}

      {settings.showMemoryUsage && (
        <>
          <div className={styles.memoryRow}>
            <span>{t("Memory")}</span>
            <span title={memory?.shared ? t("Shared with other tabs in the same process") : undefined}>
              {memory ? `${formatBytes(memory.bytes)}${memory.shared ? " (shared)" : ""}` : "–"}
            </span>
          </div>
          <div className={styles.memoryRow}>
            <span>CPU</span>
            {/* `cpuPercent` is null on a renderer's first-ever sample (CPU%
                needs two readings to exist at all — see memory.rs) as well
                as while there's no figure yet, so both render the same "—". */}
            <span>{memory?.cpuPercent != null ? `${Math.round(memory.cpuPercent)}%` : "–"}</span>
          </div>
        </>
      )}
    </div>
  );
}
