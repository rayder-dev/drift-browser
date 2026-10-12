import type { Settings } from "./settings";

// Port of layout_metrics in src-tauri/src/state/browser_state.rs: how much of the window the
// browser's own UI covers, which is what a tab's page must stay out of.
// The numbers must match src/lib/chromeMetrics.ts, which the UI draws its rows from.

const TITLEBAR_HEIGHT = 44;
const TOOLBAR_HEIGHT = 44;
const BOOKMARKS_BAR_HEIGHT = 36;
/** Pixels taken off every chrome row by the compact setting. */
const COMPACT_ROW_TRIM = 12;

export interface LayoutMetrics {
  /** Height of the rows across the top (0 when the tabs live in a sidebar). */
  chromeHeight: number;
  /** Width of the sidebar on the left (0 for horizontal tabs). */
  sidebarInset: number;
}

export function layoutMetrics(settings: Pick<Settings, "compactUi" | "showBookmarksBar" | "tabLayout" | "sidebarWidth">): LayoutMetrics {
  const compact = settings.compactUi ? COMPACT_ROW_TRIM : 0;
  const bookmarksBar = settings.showBookmarksBar ? BOOKMARKS_BAR_HEIGHT - compact : 0;
  if (settings.tabLayout === "vertical") {
    // No titlebar and no toolbar row: window buttons, navigation, the address bar and the action
    // buttons all live in the sidebar. The bookmarks bar is no row either: it slides in over the page.
    return { chromeHeight: 0, sidebarInset: settings.sidebarWidth };
  }
  return { chromeHeight: TITLEBAR_HEIGHT - compact + (TOOLBAR_HEIGHT - compact) + bookmarksBar, sidebarInset: 0 };
}
