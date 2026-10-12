import { useCallback, useState } from "react";

/** The edge of the page the Insight panel is docked to — as in Chrome's
 * DevTools, the page stays in view beside or above it. */
export type DockSide = "right" | "left" | "bottom";

export interface InsightDock {
  side: DockSide;
  /** Width when docked to a side, height when docked to the bottom. */
  size: number;
}

/** Starting sizes, and what a panel moved to another edge takes there —
 * a 440px-wide side panel makes no sense as a 440px-tall bottom one on a
 * laptop screen. */
export const DEFAULT_DOCK_SIZE: Record<DockSide, number> = { right: 440, left: 440, bottom: 300 };

const STORAGE_KEY = "drift.insightDock";

function load(): InsightDock {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<InsightDock>;
      if (
        (parsed.side === "right" || parsed.side === "left" || parsed.side === "bottom") &&
        typeof parsed.size === "number" &&
        Number.isFinite(parsed.size)
      ) {
        return { side: parsed.side, size: parsed.size };
      }
    }
  } catch {
    // Storage unavailable: the default it is.
  }
  return { side: "right", size: DEFAULT_DOCK_SIZE.right };
}

function save(dock: InsightDock) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(dock));
  } catch {
    // A preference, not data: losing it costs a drag.
  }
}

/** Where the panel is docked and how big it is, remembered across launches
 * in this window's chrome. */
export function useInsightDock() {
  const [dock, setDock] = useState<InsightDock>(load);

  const moveTo = useCallback((side: DockSide) => {
    setDock((prev) => {
      if (prev.side === side) return prev;
      const next = { side, size: DEFAULT_DOCK_SIZE[side] };
      save(next);
      return next;
    });
  }, []);

  const resize = useCallback((size: number, persist: boolean) => {
    setDock((prev) => {
      const next = { ...prev, size: Math.round(size) };
      if (persist) save(next);
      return next;
    });
  }, []);

  return { dock, moveTo, resize };
}
