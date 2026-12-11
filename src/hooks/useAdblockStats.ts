import { useEffect, useState } from "react";
import { listen } from "../lib/events";
import { getTabBlockedCount } from "../lib/ipcApi";
import { useResetOnChange } from "./useResetOnChange";

interface AdblockCountEvent {
  id: string | null;
  tabCount: number;
  total: number;
}

export function useAdblockStats(activeTabId: string | null) {
  const [blockedCount, setBlockedCount] = useState(0);

  useResetOnChange(activeTabId, () => setBlockedCount(0));

  useEffect(() => {
    if (!activeTabId) return;
    let cancelled = false;

    getTabBlockedCount(activeTabId)
      .then((count) => {
        if (!cancelled) setBlockedCount(count);
      })
      .catch(() => {});

    let settle: ReturnType<typeof setTimeout> | null = null;
    const unlisten = listen<AdblockCountEvent>("adblock-count-changed", (event) => {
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
