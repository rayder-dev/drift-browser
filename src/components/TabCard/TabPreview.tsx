import { Gauge } from "lucide-react";
import { TabInfo } from "../../lib/ipcApi";
import { useThumbnail } from "../../lib/thumbnailService";
import { formatBytes, useTabMemory } from "../../lib/memoryService";
import type { TabMemory } from "../../lib/ipcApi";
import { domainOf } from "../../lib/url";
import { useTabSystem } from "../../state/useTabSystem";
import { Favicon } from "./Favicon";
import styles from "./TabPreview.module.css";
import { t, tabTitle } from "../../i18n";

export interface TabPreviewViewProps {
  tab: TabInfo;
  loading: boolean;
  visible: boolean;
  thumbnailUrl: string | null;
  showUrl: boolean;
  showMemory: boolean;
  memory: TabMemory | null;
  throttleLevel: number;
  onResume: () => void;
}

export function TabPreviewView({ tab, loading, visible, thumbnailUrl, showUrl, showMemory, memory, throttleLevel, onResume }: TabPreviewViewProps) {
  return (
    <div className={styles.card} data-visible={visible}>
      <div className={styles.thumbnailFrame}>
        {thumbnailUrl ? (
          <img className={styles.thumbnail} src={thumbnailUrl} alt="" data-loaded="true" />
        ) : (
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
          {showUrl && <div className={styles.domain}>{domainOf(tab.url)}</div>}
        </div>
      </div>

      {throttleLevel > 0 && (
        <div className={styles.throttleRow}>
          <Gauge size={13} className={styles.throttleIcon} />
          <span className={styles.throttleText}>{throttleLevel > 1 ? t("Throttled hard") : t("Throttled")}</span>
          <button
            type="button"
            className={styles.throttleButton}
            title={t("Run this tab at full speed until it goes over budget again")}
            onClick={(e) => {
              e.stopPropagation();
              onResume();
            }}
          >
            {t("Resume")}
          </button>
        </div>
      )}

      {showMemory && (
        <>
          <div className={styles.memoryRow}>
            <span>{t("Memory")}</span>
            <span title={memory?.shared ? t("Shared with other tabs in the same process") : undefined}>
              {memory ? `${formatBytes(memory.bytes)}${memory.shared ? " (shared)" : ""}` : "–"}
            </span>
          </div>
          <div className={styles.memoryRow}>
            <span>CPU</span>
            <span>{memory?.cpuPercent != null ? `${Math.round(memory.cpuPercent)}%` : "–"}</span>
          </div>
        </>
      )}
    </div>
  );
}

interface TabPreviewProps {
  tab: TabInfo;
  loading: boolean;
  visible: boolean;
}

export function TabPreview({ tab, loading, visible }: TabPreviewProps) {
  const { settings, throttledTabIds, releaseThrottle } = useTabSystem();
  const thumbnail = useThumbnail(tab.id);
  const memory = useTabMemory(tab.id, settings.showMemoryUsage && visible);

  return (
    <TabPreviewView
      tab={tab}
      loading={loading}
      visible={visible}
      thumbnailUrl={thumbnail?.dataUrl ?? null}
      showUrl={settings.showUrlInPreview}
      showMemory={settings.showMemoryUsage}
      memory={memory}
      throttleLevel={throttledTabIds.get(tab.id) ?? 0}
      onResume={() => releaseThrottle(tab.id)}
    />
  );
}
