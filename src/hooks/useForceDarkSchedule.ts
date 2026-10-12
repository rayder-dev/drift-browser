import { useEffect } from "react";
import { currentHour, isNightHour } from "../lib/theme";
import type { Settings, SettingsPatch } from "../lib/tauriApi";

/** How often the clock is re-read. The schedule has two boundaries in a day
 * (see `isNightHour`), so a minute is far finer than it needs to be and
 * still costs one comparison. */
const TICK_MS = 60_000;

/**
 * Keeps page dark mode in step with the time of day, when the person has
 * asked for that.
 *
 * This closes a gap the browser's own chrome doesn't have: page content
 * otherwise stays whatever the site chose, so the window could go dark in
 * the evening while every page in it stayed white. It drives the existing
 * `forceDarkWebContent` switch rather than adding a second one — everything
 * downstream (the per-tab initial state baked in at webview creation, the
 * live `eval` push in `commands::settings::update_settings`) goes on reading
 * one boolean and needed no changes at all.
 *
 * Deliberately resolved from the *clock*, not from the browser's own theme
 * selection: a person who has the interface pinned to Light has said
 * something about the browser's own chrome, not about whether web pages
 * should be readable at midnight. Reading the hour keeps this one schedule
 * with one meaning, independent of `useTheme`.
 *
 * Owned by `TabSystemContext` because it writes a setting, and a setting
 * written from two documents at once is a setting that flickers: the
 * settings page is a tab webview of its own and mounts this nowhere.
 */
export function useForceDarkSchedule(
  settings: Settings,
  patchSettings: (patch: SettingsPatch) => void,
) {
  const enabled = settings.forceDarkFollowsTheme;
  const active = settings.forceDarkWebContent;

  useEffect(() => {
    if (!enabled) return;

    function sync() {
      const shouldBeDark = isNightHour(currentHour());
      if (shouldBeDark !== active) {
        patchSettings({ forceDarkWebContent: shouldBeDark });
      }
    }

    sync();
    const timer = setInterval(sync, TICK_MS);
    return () => clearInterval(timer);
  }, [enabled, active, patchSettings]);
}
