import { useCallback, useState } from "react";

export type DockSide = "right" | "left" | "bottom";

export interface InsightDock {
  side: DockSide;
  size: number;
}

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
    void 0;
  }
  return { side: "right", size: DEFAULT_DOCK_SIZE.right };
}

function save(dock: InsightDock) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(dock));
  } catch {
    void 0;
  }
}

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
