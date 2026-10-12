import { useEffect, useState } from "react";
import { listen } from "../lib/events";
import { ChevronDown, ShieldCheck, Trash2 } from "lucide-react";
import { useTheme } from "../hooks/useTheme";
import { clearAdblockStats, getAdblockSiteStats, SiteBlockedStats } from "../lib/tauriApi";
import styles from "./AdblockStatsPage.module.css";
import { getUiLanguage, t, tn } from "../i18n";
import { CATEGORY_LABELS, groupByCategory } from "../lib/trackerCategory";

export function AdblockStatsPage() {
  useTheme();

  const [sites, setSites] = useState<SiteBlockedStats[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  function refresh() {
    void getAdblockSiteStats().then((result) => {
      setSites(result);
      setLoaded(true);
    });
  }

  useEffect(() => {
    refresh();

    // This page is a tab of its own, and what it lists keeps happening while
    // it is open — every blocked request in every other tab. Read once, it
    // stood at the numbers it had when it opened, with nothing to press to
    // bring it up to date.
    //
    // Coalesced rather than refetched per event: the backend announces every
    // blocked request (that is the same signal the toolbar counter runs on),
    // and a busy page produces them in bursts. A second between reads is
    // well under noticing and turns a burst into one round trip.
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unlisten = listen("adblock-count-changed", () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        refresh();
      }, 1000);
    });
    return () => {
      if (timer) clearTimeout(timer);
      void unlisten.then((fn) => fn());
    };
  }, []);

  function toggleExpanded(site: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(site)) next.delete(site);
      else next.add(site);
      return next;
    });
  }

  async function handleClear() {
    await clearAdblockStats();
    refresh();
  }

  const totalBlocked = sites.reduce((sum, s) => sum + s.total, 0);

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <ShieldCheck size={20} strokeWidth={2.25} className={styles.headerIcon} />
        <h1 className={styles.title}>{t("Tracker Activity")}</h1>
        <button
          className={styles.clearButton}
          onClick={() => void handleClear()}
          disabled={sites.length === 0}
        >
          <Trash2 size={13} strokeWidth={2.25} />
          {t("Clear")}
        </button>
      </div>

      {loaded && sites.length > 0 && (
        <div className={styles.summary}>
          {t("{0} tracking/ad requests blocked across {1} this session.", {
            0: totalBlocked.toLocaleString(getUiLanguage()),
            1: tn(sites.length, "{n} site", "{n} sites"),
          })}
        </div>
      )}

      {loaded && sites.length === 0 && (
        <div className={styles.empty}>
          {t("Nothing blocked yet this session – browse a bit and check back here.")}
        </div>
      )}

      <div className={styles.list} data-stagger>
        {sites.map((site) => {
          const isOpen = expanded.has(site.site);
          return (
            <div className={styles.siteCard} key={site.site}>
              <button className={styles.siteRow} onClick={() => toggleExpanded(site.site)}>
                <ChevronDown
                  size={13}
                  strokeWidth={2.25}
                  className={styles.chevron}
                  data-open={isOpen}
                />
                <span className={styles.siteName}>{site.site}</span>
                <span className={styles.siteTrackers}>
                  {tn(site.topTrackers.length, "{n} tracker", "{n} trackers")}
                </span>
                <span className={styles.siteTotal}>{site.total.toLocaleString(getUiLanguage())}</span>
              </button>
              {isOpen && (
                <div className={styles.trackerList}>
                  {groupByCategory(site.topTrackers).map((group) => (
                    <div key={group.category}>
                      <div className={styles.categoryHeader}>
                        <span>{t(CATEGORY_LABELS[group.category])}</span>
                        <span>{group.items.reduce((sum, i) => sum + i.count, 0).toLocaleString(getUiLanguage())}</span>
                      </div>
                      {group.items.map((tracker) => (
                        <div className={styles.trackerRow} key={tracker.host}>
                          <span className={styles.trackerHost}>{tracker.host}</span>
                          <span className={styles.trackerCount}>{tracker.count.toLocaleString(getUiLanguage())}</span>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
