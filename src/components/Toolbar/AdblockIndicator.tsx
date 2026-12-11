import { useState } from "react";
import { emitTo } from "@ipc/event";
import { ShieldCheck } from "lucide-react";
import { ADBLOCK_STATS_URL, getTabBlockedHosts, TrackerCount } from "../../lib/ipcApi";
import styles from "./AdblockIndicator.module.css";
import { t, tn } from "../../i18n";
import { windowLabel } from "../../lib/windowLabel";

interface AdblockIndicatorProps {
  count: number;
  tabId: string | null;
}

function shortCount(count: number): string {
  return count < 10_000 ? String(count) : new Intl.NumberFormat(undefined, { notation: "compact" }).format(count);
}

const TOOLTIP_HOSTS = 8;

function tooltip(count: number, hosts: TrackerCount[]): string {
  const heading = t("Ads/trackers blocked – click for details");
  if (count === 0 || hosts.length === 0) return heading;
  const lines = hosts.slice(0, TOOLTIP_HOSTS).map((h) => `${h.host}  ×${h.count}`);
  const hidden = hosts.slice(TOOLTIP_HOSTS).reduce((sum, h) => sum + h.count, 0);
  if (hidden > 0) lines.push(t("…and {0} more", { 0: String(hidden) }));
  const names = tn(hosts.length, "{n} tracker", "{n} trackers");
  return `${heading}\n${names}:\n${lines.join("\n")}`;
}

export function AdblockIndicator({ count, tabId }: AdblockIndicatorProps) {
  const [hosts, setHosts] = useState<TrackerCount[]>([]);

  function refresh() {
    if (!tabId || count === 0) {
      setHosts([]);
      return;
    }
    void getTabBlockedHosts(tabId)
      .then(setHosts)
      .catch(() => setHosts([]));
  }

  return (
    <button
      className={styles.indicator}
      title={tooltip(count, hosts)}
      onMouseEnter={refresh}
      onFocus={refresh}
      onClick={() => void emitTo(windowLabel(), "open-new-tab", { url: ADBLOCK_STATS_URL })}
      data-toolbar-anchor="ads-tracker"
    >
      <ShieldCheck size={14} strokeWidth={2.25} className={styles.icon} />
      <span className={styles.count}>{shortCount(count)}</span>
    </button>
  );
}
