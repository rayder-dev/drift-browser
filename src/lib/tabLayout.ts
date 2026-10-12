/** The narrowest a tab may be made, in pixels: the least width in which the
 * tab in front still shows its icon, its sound badge and its close button
 * without any of them touching (see the narrow-tab rules in
 * components/TabBar/TabBar.module.css). Mirrors `MIN_TAB_WIDTH_FLOOR` in
 * src-tauri/src/settings/storage.rs, which keeps the saved setting at or above
 * it. */
export const MIN_TAB_WIDTH = 70;

/** `Settings::minTabWidth` as the strip should use it. A value saved before
 * the floor existed (down to 60) is raised rather than trusted, or the tab in
 * front would spill past its own edge. */
export function effectiveMinTabWidth(saved: number): number {
  return Math.max(MIN_TAB_WIDTH, saved);
}
