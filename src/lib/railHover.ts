import { useSyncExternalStore } from "react";
import { setRailExpanded } from "./ipcApi";

export const RAIL_EXPANDED_WIDTH_PX = 232;

let expanded = false;
const listeners = new Set<() => void>();

export function setRailHover(next: boolean): void {
  if (next === expanded) return;
  expanded = next;
  void setRailExpanded(next).catch(() => {});
  for (const listener of listeners) listener();
}

export function useRailHover(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => expanded,
  );
}
