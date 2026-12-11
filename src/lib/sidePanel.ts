import { chromeHeightFor, sidebarInsetFor } from "./chromeMetrics";
import { showOverlay, Settings } from "./ipcApi";

export const SIDE_PANEL_WIDTH = 380;

export function openSidePanel(
  kind: string,
  settings: Pick<Settings, "tabLayout" | "showBookmarksBar" | "compactUi" | "sidebarWidth" | "sidebarCollapsed">,
): Promise<void> {
  const top = chromeHeightFor(settings.tabLayout, {
    showBookmarksBar: settings.showBookmarksBar,
    compactUi: settings.compactUi,
    sidebarCollapsed: settings.sidebarCollapsed,
  });
  const inset = sidebarInsetFor(settings);
  const width = Math.min(SIDE_PANEL_WIDTH, Math.max(window.innerWidth - inset, 0));
  return showOverlay(kind, {
    left: window.innerWidth - width,
    top,
    width,
    height: Math.max(window.innerHeight - top, 0),
  });
}
