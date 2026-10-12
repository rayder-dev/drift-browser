import { useCallback, useEffect, useRef, useState } from "react";
import { emit } from "@tauri-apps/api/event";
import { listen } from "../lib/events";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  colorSchemeFor,
  CustomColors,
  CUSTOM_STORAGE_KEY,
  getInitialCustomColors,
  getInitialOwnColors,
  getInitialSelection,
  isThemePalette,
  matchPreset,
  migrateSelection,
  OWN_STORAGE_KEY,
  parseCustomColors,
  STORAGE_KEY,
  ThemeSelection,
} from "../lib/theme";
import { getActiveProfile } from "../lib/tauriApi";
import { accentAt, onThemesChanged, startThemeRegistry, themeForColors } from "../lib/themePacks";
import { isChromeLabel } from "../lib/windowLabel";

/** Whether this document is the browser chrome itself (a browser window's own
 * webview). Its localStorage lives in a WebView2 folder of its own; every
 * other page that themes itself — the overlay, New Tab, Settings, History —
 * is a tab-profile webview, whose storage "Clear browsing data" wipes along
 * with every website's. */
function isChromeDocument(): boolean {
  try {
    return isChromeLabel(getCurrentWebview().label);
  } catch {
    return false;
  }
}

/** Writes the two Custom-theme colors onto `<html>` as CSS custom
 * properties. Harmless to call regardless of which theme is actually
 * selected — `[data-theme="custom"]` is the only rule that reads them —
 * and keeping them always in sync means switching *to* Custom never shows
 * a flash of stale colors from whenever they were last set. */
function applyCustomColorVars(colors: CustomColors) {
  const root = document.documentElement.style;
  // Read by `[data-theme="custom"]` in theme.css as its `color-scheme`, which
  // is what the engine's own controls (a <select>'s list) are drawn in.
  root.setProperty("--custom-color-scheme", colorSchemeFor(colors.panel));
  root.setProperty("--custom-panel", colors.panel);
  root.setProperty("--custom-text", colors.text);
  if (colors.accent) root.setProperty("--custom-accent", colors.accent);
  else root.removeProperty("--custom-accent");
}

/**
 * Owns the current theme selection (light, dark, or custom) and, for
 * custom, the two colors it's built from. Applies `data-theme` and the
 * custom color variables to `<html>`, and persists and cross-syncs both.
 */
export function useTheme() {
  const [selection, setSelectionState] = useState<ThemeSelection>(() => {
    const initial = getInitialSelection();
    // Applied synchronously during the initializer (not in an effect) so
    // the correct theme is already on <html> before first paint — avoids a
    // flash of the wrong theme on load.
    document.documentElement.setAttribute("data-theme", initial);
    return initial;
  });
  const [customColors, setCustomColorsState] = useState<CustomColors>(() => {
    const initial = getInitialCustomColors();
    applyCustomColorVars(initial);
    return initial;
  });

  // Mirrors `selection`/`customColors` so the two `apply*` functions below
  // can compare against the current value without needing them in their
  // (intentionally empty) dependency arrays.
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const customColorsRef = useRef(customColors);
  customColorsRef.current = customColors;
  // Set while applying a value that arrived from another webview, so the
  // effect below knows not to rebroadcast it. Two independent flags: a
  // selection change and a custom-color change are two different events on
  // two different channels, and conflating them would let one suppress the
  // other's own broadcast.
  const fromRemoteSelectionRef = useRef(false);
  const fromRemoteCustomRef = useRef(false);
  // Profile-specific localStorage keys — start with the shared default so
  // the first paint reads the right value synchronously, then migrate to a
  // per-profile key once getActiveProfile() resolves. This prevents two
  // simultaneously-open profiles from overwriting each other's preference.
  const storageKeyRef = useRef(STORAGE_KEY);
  const customStorageKeyRef = useRef(CUSTOM_STORAGE_KEY);
  // The effects below run once on mount with whatever could be read
  // *synchronously* — the shared, pre-migration localStorage keys, not this
  // profile's own (only reachable after `getActiveProfile()` resolves,
  // below). Persisting or broadcasting that value would be publishing a
  // guess. See the fuller explanation this used to carry: a hook instance
  // that mounts later than the app's own (the theme menu, previously) used
  // to broadcast that stale guess to every other webview on every open.
  const firstRunRef = useRef(true);
  // Its own flag for the colour effect. Sharing `firstRunRef` was a real bug:
  // the selection effect runs first on mount and clears it, so the colour
  // effect then treated its mount as a change — it saved and *broadcast* the
  // colours this document had read from the shared, pre-profile key. Every
  // page that opened (a new tab, the overlay) announced those stale colours,
  // the chrome adopted them, and a chosen preset came back as "Custom" after
  // a restart.
  const firstCustomRunRef = useRef(true);
  const [ownColors, setOwnColorsState] = useState<CustomColors>(() => getInitialOwnColors());
  const ownStorageKeyRef = useRef(OWN_STORAGE_KEY);
  // Settles once this document is listening for theme broadcasts, so a sync
  // request is never answered before the answer can be heard.
  const listenersReadyRef = useRef<Promise<void> | null>(null);

  useEffect(() => {
    getActiveProfile().then((id) => {
      const profileKey = `${STORAGE_KEY}-${id}`;
      const profileCustomKey = `${CUSTOM_STORAGE_KEY}-${id}`;
      // Through `migrateSelection`/`parseCustomColors`, not read straight: a
      // preference naming a palette that has since been removed, or a
      // corrupted color pair, would put the window in an unstyled or
      // half-styled state.
      const profileSelection = migrateSelection(localStorage.getItem(profileKey));
      const profileCustom = parseCustomColors(localStorage.getItem(profileCustomKey));
      const profileOwnKey = `${OWN_STORAGE_KEY}-${id}`;
      const profileOwn = parseCustomColors(localStorage.getItem(profileOwnKey));
      storageKeyRef.current = profileKey;
      customStorageKeyRef.current = profileCustomKey;
      ownStorageKeyRef.current = profileOwnKey;
      if (profileOwn) setOwnColorsState(profileOwn);

      if (profileSelection) {
        localStorage.setItem(profileKey, profileSelection);
        applySelection(profileSelection);
      } else if (!isChromeDocument()) {
        // Nothing stored here usually means the storage was wiped — "Clear
        // browsing data" takes this webview's along with every site's — not
        // a first run. Saving the default now would make every page opened
        // from here on show it, whatever the chrome is actually using; ask
        // the chrome instead, whose answer arrives as an ordinary
        // `theme-changed` and is stored by the effects below.
        void (listenersReadyRef.current ?? Promise.resolve()).then(() =>
          emit("theme-sync-request"),
        );
      } else {
        // First run for this profile: persist the current value under the
        // new key so it survives the next launch without falling back to
        // the shared default (which another profile may overwrite).
        localStorage.setItem(profileKey, selectionRef.current);
      }

      if (profileCustom) {
        localStorage.setItem(profileCustomKey, JSON.stringify(profileCustom));
        applyCustomColors(profileCustom);
      } else {
        localStorage.setItem(profileCustomKey, JSON.stringify(customColorsRef.current));
      }
    });
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", selection);
    // Mount is not a change: nothing is persisted or announced on the first
    // run.
    if (firstRunRef.current) {
      firstRunRef.current = false;
      return;
    }
    localStorage.setItem(storageKeyRef.current, selection);
    // Broadcasts to every other window/webview — see the listener below for
    // why this, not just the "storage" event, is needed for the change to
    // actually reach tab content pages (newtab.html etc).
    //
    // Suppressed when this change *arrived* as a broadcast: otherwise every
    // webview that received the event re-emitted it from this effect, so a
    // single theme click cost one emit per open webview and each of those
    // was delivered to every webview again — quadratic in tab count, and
    // paid entirely to redistribute a value everyone already had.
    if (fromRemoteSelectionRef.current) {
      fromRemoteSelectionRef.current = false;
    } else {
      // emit() is process-scoped in Tauri: it reaches every webview in this
      // app instance (newtab, overlay, all content tabs) but NOT other
      // simultaneously-open profile windows (separate OS processes).
      void emit("theme-changed", selection);
    }
  }, [selection]);

  useEffect(() => {
    applyCustomColorVars(customColors);
    if (firstCustomRunRef.current) {
      firstCustomRunRef.current = false;
      return;
    }
    // Colours that are not a preset are the reader's own: kept apart, so
    // choosing a preset later does not lose them. An installed theme's
    // palette is not theirs either.
    //
    // Only an edit made here counts. Colours that arrive from elsewhere (the
    // stored palette applied at startup, another window's broadcast) can be
    // an installed theme's before the theme list has loaded in this
    // document, which made them look like the reader's own and overwrote the
    // real ones. The window that made the edit already stored them; read
    // them back instead.
    if (fromRemoteCustomRef.current) {
      const own = parseCustomColors(localStorage.getItem(ownStorageKeyRef.current));
      if (own) setOwnColorsState(own);
    } else if (!matchPreset(customColors) && !isThemePalette(customColors)) {
      setOwnColorsState(customColors);
      localStorage.setItem(ownStorageKeyRef.current, JSON.stringify(customColors));
    }
    localStorage.setItem(customStorageKeyRef.current, JSON.stringify(customColors));
    if (fromRemoteCustomRef.current) {
      fromRemoteCustomRef.current = false;
    } else {
      void emit("theme-custom-changed", customColors);
    }
  }, [customColors]);

  // Each tab's page content (e.g. the New Tab page) is a separate native
  // webview with its own document and JS runtime — it shares localStorage
  // with the chrome window but doesn't share React state, so a theme change
  // made in the chrome's ThemeSwitcher wouldn't otherwise reach it. Tauri's
  // own event bus is what every other cross-webview sync in this app relies
  // on (bookmarks-changed, downloads-changed, etc.).
  function applySelection(next: ThemeSelection) {
    // Already on this theme — nothing to apply, and re-setting state here
    // would leave the remote flag armed with no effect run to consume it,
    // which would then swallow the *next* genuine local change. Still
    // stored: the answer to a sync request (see the profile effect) often
    // matches what this document already shows, and is exactly what its
    // emptied storage needs to hold again.
    if (selectionRef.current === next) {
      localStorage.setItem(storageKeyRef.current, next);
      return;
    }
    fromRemoteSelectionRef.current = true;
    setSelectionState(next);
    document.documentElement.setAttribute("data-theme", next);
  }

  function applyCustomColors(next: CustomColors) {
    const current = customColorsRef.current;
    if (current.panel === next.panel && current.text === next.text && current.accent === next.accent) {
      localStorage.setItem(customStorageKeyRef.current, JSON.stringify(next));
      return;
    }
    fromRemoteCustomRef.current = true;
    setCustomColorsState(next);
    applyCustomColorVars(next);
  }

  useEffect(() => {
    const unlistenSelection = listen<ThemeSelection>("theme-changed", (event) => {
      applySelection(event.payload);
    });
    const unlistenCustom = listen<CustomColors>("theme-custom-changed", (event) => {
      applyCustomColors(event.payload);
    });
    // Answered by the chrome only: its storage is the one nothing clears.
    const unlistenSync = listen("theme-sync-request", () => {
      if (!isChromeDocument()) return;
      void emit("theme-changed", selectionRef.current);
      void emit("theme-custom-changed", customColorsRef.current);
    });
    listenersReadyRef.current = Promise.all([unlistenSelection, unlistenCustom]).then(() => {});
    return () => {
      unlistenSelection.then((fn) => fn());
      unlistenCustom.then((fn) => fn());
      unlistenSync.then((fn) => fn());
    };
  }, []);

  // The installed themes, and which of them (if any) the colours in use are.
  // Marked on `<html>` as `data-scene` so whatever draws a scene -- the New
  // Tab page -- needs no copy of this state, only to watch the attribute.
  useEffect(() => {
    startThemeRegistry();
    const mark = () => {
      const theme = themeForColors(selection, customColors);
      if (theme?.hasScene) document.documentElement.dataset.scene = theme.id;
      else delete document.documentElement.dataset.scene;
    };
    mark();
    return onThemesChanged(mark);
  }, [selection, customColors]);

  // A theme that changes its accent with the time of day (the space theme)
  // is moved by the chrome only: the colours it sets reach every other window
  // through the ordinary theme broadcast.
  useEffect(() => {
    if (!isChromeDocument()) return;
    const tick = () => {
      const theme = themeForColors(selectionRef.current, customColorsRef.current);
      if (!theme || theme.accentByTime.length === 0) return;
      const accent = accentAt(theme, new Date());
      if (accent.toLowerCase() !== (customColorsRef.current.accent ?? "").toLowerCase()) {
        setCustomColorsState((current) => ({ ...current, accent }));
      }
    };
    tick();
    const timer = window.setInterval(tick, 60_000);
    const stop = onThemesChanged(tick);
    return () => {
      window.clearInterval(timer);
      stop();
    };
  }, []);

  const setSelection = useCallback((next: ThemeSelection) => {
    setSelectionState(next);
  }, []);

  const setCustomColors = useCallback((next: Partial<CustomColors>) => {
    setCustomColorsState((current) => ({ ...current, ...next }));
  }, []);

  return { selection, setSelection, customColors, setCustomColors, ownColors };
}
