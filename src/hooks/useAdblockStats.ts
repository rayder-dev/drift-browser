import { useEffect, useState } from "react";
import { listen } from "../lib/events";
import { getTabBlockedCount } from "../lib/tauriApi";
import { useResetOnChange } from "./useResetOnChange";

interface AdblockCountEvent {
  /** Tab the blocks were attributed to; null when it could not be resolved. */
  id: string | null;
  /** Blocked on the page that tab is currently showing. */
  tabCount: number;
  /** Session-wide total, which the tracker dashboard reports. */
  total: number;
}

/**
 * Blocked-request count for the active tab's current page.
 *
 * Deliberately per-tab rather than the session total this used to show: a
 * badge next to one page's address bar reporting an ever-growing
 * process-wide number told you nothing about the page you were looking at,
 * and never went down. The session total is still available from the tracker
 * dashboard (`getBlockedCount`).
 */
export function useAdblockStats(activeTabId: string | null) {
  const [blockedCount, setBlockedCount] = useState(0);

  // Zeroed during the render that notices the tab change, not in the effect
  // below: an effect runs after the paint, so the badge showed the previous
  // tab's count for a frame every time. See useResetOnChange.
  useResetOnChange(activeTabId, () => setBlockedCount(0));

  useEffect(() => {
    if (!activeTabId) return;
    let cancelled = false;

    // Fetched on tab switch as well as listened for: the event only fires
    // while requests are actively being blocked, so switching to a tab that
    // finished loading earlier would otherwise show the previous tab's count.
    getTabBlockedCount(activeTabId)
      .then((count) => {
        if (!cancelled) setBlockedCount(count);
      })
      .catch(() => {});

    // Rust sends at most one update per half second, on the leading edge, so
    // whatever was blocked after the last one of a burst never arrived and
    // the shield settled below the real figure. The count is asked for once
    // more when the burst has gone quiet.
    let settle: ReturnType<typeof setTimeout> | null = null;
    const unlisten = listen<AdblockCountEvent>("adblock-count-changed", (event) => {
      // Events arrive from every tab, including background ones.
      if (event.payload.id !== activeTabId) return;
      setBlockedCount(event.payload.tabCount);
      if (settle) clearTimeout(settle);
      settle = setTimeout(() => {
        settle = null;
        getTabBlockedCount(activeTabId)
          .then((count) => {
            if (!cancelled) setBlockedCount(count);
          })
          .catch(() => {});
      }, 700);
    });
    return () => {
      cancelled = true;
      if (settle) clearTimeout(settle);
      unlisten.then((fn) => fn());
    };
  }, [activeTabId]);

  return blockedCount;
}
