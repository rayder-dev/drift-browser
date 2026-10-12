import type { BrowserEngine } from "../engine/BrowserEngine";

/**
 * Commands the UI calls while it starts up whose features are not ported yet. Each answers with
 * what the old backend answers when there is nothing: no groups, no plugins, no wallpaper. The
 * page then draws itself instead of failing on the first missing command.
 *
 * This is a to-do list, not an implementation. Every name here is in docs/ELECTRON-PORT-STATUS.md
 * until it gets a real handler, and the list is printed when the browser starts.
 */
const NOT_PORTED: readonly (readonly [command: string, emptyAnswer: unknown])[] = [
  ["list_tab_groups", []],
  ["get_throttled_tabs", []],
  ["list_plugin_ui", []],
  ["list_themes", []],
  ["get_newtab_wallpaper", null],
  ["get_app_lock_status", { enabled: false, unlocked: true }],
  ["set_insight_panel_open", null],
  // Cut-outs in the page's corner so the tab preview card shows through. A view cannot be clipped
  // the way the old window region was; the preview will be drawn in the overlay instead.
  ["set_content_overlay", null],
  ["save_tab_groups", null],
  ["get_zoom", 1],
  ["get_tab_blocked_count", 0],
  ["set_page_theme", null],
];

export function registerNotPortedCommands(engine: BrowserEngine): string[] {
  for (const [command, emptyAnswer] of NOT_PORTED) {
    if (engine.commands.has(command)) continue; // ported since this list was written
    engine.commands.register(command, {
      allow: ["chrome", "overlay", "internal"],
      // Arguments are ignored: nothing is stored yet, so there is nothing to validate them against.
      validate: () => undefined,
      handler: () => emptyAnswer,
    });
  }
  return NOT_PORTED.map(([command]) => command);
}
