import { TabLayout } from "./tauriApi";

// Must equal TITLEBAR_HEIGHT/TOOLBAR_HEIGHT/BOOKMARKS_BAR_HEIGHT in
// src-tauri/src/state/browser_state.rs.
export const TITLEBAR_HEIGHT_PX = 44;
export const TOOLBAR_HEIGHT_PX = 44;
export const BOOKMARKS_BAR_HEIGHT_PX = 36;

// Pixels removed from every chrome row by Settings::compactUi. Must equal
// COMPACT_ROW_TRIM in src-tauri/src/state/browser_state.rs — the two sides
// compute the same chrome height independently, and any disagreement either
// overlaps the content webview or leaves a transparent strip.
export const COMPACT_ROW_TRIM_PX = 12;

// Must equal --chrome-height in src/styles/theme.css and CHROME_HEIGHT in
// src-tauri/src/state/browser_state.rs — the horizontal-layout total. Kept
// as a plain constant for existing callers that don't (yet) vary by layout;
// prefer chromeHeightFor() for anything that needs to match Rust's
// layout_metrics exactly in both modes.
export const CHROME_HEIGHT_PX = TITLEBAR_HEIGHT_PX + TOOLBAR_HEIGHT_PX + BOOKMARKS_BAR_HEIGHT_PX;

// Must equal READING_PANEL_WIDTH in src-tauri/src/state/browser_state.rs —
// the reading-mode side panel's width, reserved as a right inset on the
// content webview whenever the panel is open (see ReadingPanel.tsx).
export const READING_PANEL_WIDTH_PX = 400;

// Must equal INSIGHT_PANEL_WIDTH in src-tauri/src/state/browser_state.rs —
// the Insight (developer tools) side panel's width, reserved as a right
// inset the same way READING_PANEL_WIDTH_PX is (see InsightPanel.tsx).
export const INSIGHT_PANEL_WIDTH_PX = 440;

// Mirrors layout_metrics's chrome_height branch in
// src-tauri/src/state/browser_state.rs: vertical mode has no titlebar row
// (WindowControls.tsx renders nothing there — its minimize/maximize/close
// buttons move to the top of VerticalTabList instead), reclaiming that
// height for content.
export function chromeHeightFor(
  tabLayout: TabLayout,
  options?: { showBookmarksBar?: boolean; compactUi?: boolean },
): number {
  const compact = options?.compactUi ? COMPACT_ROW_TRIM_PX : 0;
  const bookmarksBar =
    options?.showBookmarksBar === false ? 0 : BOOKMARKS_BAR_HEIGHT_PX - compact;
  // Vertical mode has neither a titlebar nor a toolbar row: the sidebar holds
  // the window buttons, navigation, address bar and action buttons.
  // The bookmarks bar is no row there either: it slides in over the page when
  // the cursor touches the top edge (HoverBookmarksBar).
  if (tabLayout === "vertical") return 0;
  return TITLEBAR_HEIGHT_PX - compact + (TOOLBAR_HEIGHT_PX - compact) + bookmarksBar;
}
