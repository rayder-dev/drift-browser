import type { Settings } from "./settings";

const TITLEBAR_HEIGHT = 44;
const TOOLBAR_HEIGHT = 44;
const BOOKMARKS_BAR_HEIGHT = 36;
const COMPACT_ROW_TRIM = 12;

export interface LayoutMetrics {
  chromeHeight: number;
  sidebarInset: number;
}

const SIDEBAR_COLLAPSED_WIDTH = 52;

export function layoutMetrics(settings: Pick<Settings, "compactUi" | "showBookmarksBar" | "tabLayout" | "sidebarWidth" | "sidebarCollapsed">): LayoutMetrics {
  const compact = settings.compactUi ? COMPACT_ROW_TRIM : 0;
  const bookmarksBar = settings.showBookmarksBar ? BOOKMARKS_BAR_HEIGHT - compact : 0;
  if (settings.tabLayout === "vertical" && settings.sidebarCollapsed) {
    const folded = (TOOLBAR_HEIGHT - COMPACT_ROW_TRIM) + (settings.showBookmarksBar ? BOOKMARKS_BAR_HEIGHT - COMPACT_ROW_TRIM : 0);
    return { chromeHeight: folded, sidebarInset: SIDEBAR_COLLAPSED_WIDTH };
  }
  if (settings.tabLayout === "vertical") {
    return { chromeHeight: 0, sidebarInset: settings.sidebarWidth };
  }
  return { chromeHeight: TITLEBAR_HEIGHT - compact + (TOOLBAR_HEIGHT - compact) + bookmarksBar, sidebarInset: 0 };
}
