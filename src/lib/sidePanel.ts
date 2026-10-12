import { chromeHeightFor } from "./chromeMetrics";
import { showOverlay, Settings } from "./tauriApi";

/** A side panel's width, the way a browser's own side panels sit. */
export const SIDE_PANEL_WIDTH = 380;

/** Opens overlay panel `kind` as a full-height side panel down the right of
 * the content area. The page stays in view and in reach, unlike a dialog that
 * covers it.
 *
 * The insets mirror `layout_metrics` in
 * src-tauri/src/state/browser_state.rs: the vertical tab layout has no
 * titlebar row and reserves the sidebar on the left. */
export function openSidePanel(
  kind: string,
  settings: Pick<Settings, "tabLayout" | "showBookmarksBar" | "compactUi" | "sidebarWidth">,
): Promise<void> {
  const top = chromeHeightFor(settings.tabLayout, {
    showBookmarksBar: settings.showBookmarksBar,
    compactUi: settings.compactUi,
  });
  const inset = settings.tabLayout === "vertical" ? settings.sidebarWidth : 0;
  const width = Math.min(SIDE_PANEL_WIDTH, Math.max(window.innerWidth - inset, 0));
  return showOverlay(kind, {
    left: window.innerWidth - width,
    top,
    width,
    height: Math.max(window.innerHeight - top, 0),
  });
}
