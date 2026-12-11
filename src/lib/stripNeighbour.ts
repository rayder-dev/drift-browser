import type { TabInfo } from "./ipcApi";

export function neighbourIsPrivate(button: HTMLElement, side: "before" | "after", tabs: readonly TabInfo[]): boolean {
  const scope = button.closest<HTMLElement>("[role='tablist']") ?? button.parentElement;
  if (!scope) return false;
  const rows = [...scope.querySelectorAll<HTMLElement>("[data-tab-id]")];
  const row = side === "after" ? rows[0] : rows[rows.length - 1];
  const id = row?.getAttribute("data-tab-id");
  return tabs.find((t) => t.id === id)?.incognito === true;
}
