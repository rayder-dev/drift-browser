import { TabLayout } from "./ipcApi";

export const TITLEBAR_HEIGHT_PX = 44;
export const TOOLBAR_HEIGHT_PX = 44;
export const BOOKMARKS_BAR_HEIGHT_PX = 36;

export const COMPACT_ROW_TRIM_PX = 12;

export const CHROME_HEIGHT_PX = TITLEBAR_HEIGHT_PX + TOOLBAR_HEIGHT_PX + BOOKMARKS_BAR_HEIGHT_PX;

export const READING_PANEL_WIDTH_PX = 400;

export const INSIGHT_PANEL_WIDTH_PX = 440;

export const SIDEBAR_COLLAPSED_WIDTH_PX = 52;

export function sidebarInsetFor(settings: { tabLayout: TabLayout; sidebarWidth: number; sidebarCollapsed?: boolean }): number {
  if (settings.tabLayout !== "vertical") return 0;
  return settings.sidebarCollapsed ? SIDEBAR_COLLAPSED_WIDTH_PX : settings.sidebarWidth;
}

export function chromeHeightFor(
  tabLayout: TabLayout,
  options?: { showBookmarksBar?: boolean; compactUi?: boolean; sidebarCollapsed?: boolean },
): number {
  const compact = options?.compactUi ? COMPACT_ROW_TRIM_PX : 0;
  const bookmarksBar =
    options?.showBookmarksBar === false ? 0 : BOOKMARKS_BAR_HEIGHT_PX - compact;
  if (tabLayout === "vertical" && options?.sidebarCollapsed) {
    return (
      TOOLBAR_HEIGHT_PX -
      COMPACT_ROW_TRIM_PX +
      (options.showBookmarksBar === false ? 0 : BOOKMARKS_BAR_HEIGHT_PX - COMPACT_ROW_TRIM_PX)
    );
  }
  if (tabLayout === "vertical") return 0;
  return TITLEBAR_HEIGHT_PX - compact + (TOOLBAR_HEIGHT_PX - compact) + bookmarksBar;
}
