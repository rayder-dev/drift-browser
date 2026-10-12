import { MutableRefObject, useCallback, useEffect, useRef, useState } from "react";
import { listen } from "../lib/events";
import {
  getSettings,
  Settings,
  SettingsPatch,
  updateSettings,
} from "../lib/tauriApi";

/** Sends the queued patch, then whatever queued up while it was in flight.
 *
 * Outside the hook, taking the refs it works on, because it recurses through
 * its own `finally` — as a function defined during render it was a new value
 * on every pass, which is precisely what a `useCallback` with no dependencies
 * must not close over. Up here it is one stable function, and `patch` below
 * can honestly claim to depend on nothing. */
function flushPending(
  pending: MutableRefObject<SettingsPatch | null>,
  inFlight: MutableRefObject<boolean>,
) {
  const next = pending.current;
  if (!next) {
    inFlight.current = false;
    return;
  }
  pending.current = null;
  inFlight.current = true;
  void updateSettings(next).finally(() => flushPending(pending, inFlight));
}

/** What the hook shows before Rust answers — and, exported, what a test
 * needs when it has to hand a component a complete `Settings`. Kept in step
 * with `impl Default for Settings` in src-tauri/src/settings/storage.rs. */
export const FALLBACK_SETTINGS: Settings = {
  tabLayout: "horizontal",
  sidebarWidth: 160,
  previewsEnabled: true,
  previewWidth: 300,
  autoRefreshPreviews: true,
  showUrlInPreview: true,
  showMemoryUsage: true,
  showAudioStatus: true,
  previewAnimationSpeedMs: 400,
  suspendInactiveTabs: false,
  suspendAfterMinutes: 15,
  suspendUnderMemoryPressure: true,
  tabBudgetEnabled: false,
  tabCpuBudgetPercent: 25,
  tabMemoryBudgetMb: 700,
  tabBudgetRules: [],
  restoreLastSessionOnLaunch: true,
  searchSuggestionsEnabled: true,
  habitSuggestionsEnabled: false,
  forceDarkWebContent: true,
  customShortcuts: {},
  homepage: "browser://newtab",
  searchEngine: "google",
  customSearchUrl: "",
  phishingProtectionEnabled: true,
  blockThirdPartyCookies: true,
  referrerProtectionEnabled: true,
  referrerProtectionAllowlist: [],
  httpsOnlyMode: false,
  httpsOnlyAllowlist: [],
  webrtcIpProtection: false,
  syncEnabled: false,
  syncFolder: "",
  syncPassphrase: "",
  syncIntervalMinutes: 15,
  blockCookieBanners: false,
  fingerprintProtection: true,
  sendGpc: true,
  sendDnt: false,
  stripTrackingParams: true,
  trackingPrevention: "balanced",
  approximateLocation: false,
  warnInsecureForms: true,
  warnLookalikeDomains: true,
  warnRiskyDownloads: true,
  historyRetentionDays: 0,
  indexPageText: false,
  forceDarkFollowsTheme: false,
  siteUserAgents: {},
  minimumFontSize: 0,
  clearDataOnExit: false,
  clearDataWhitelist: [],
  translationTargetLang: "ru",
  uiLanguage: "auto",
  translationAutoLanguages: [],
  translationNeverSites: [],
  adblockEnabled: true,
  adblockAllowlist: [],
  turboMode: false,
  downloadDir: "",
  askWhereToSave: false,
  openDownloadWhenDone: false,
  startupMode: "restore-session",
  startupPages: [],
  openNewTabNextToCurrent: true,
  focusTabOpenedFromLink: true,
  focusNewBlankTab: true,
  blockAutoplay: false,
  ctrlTabRecentOrder: true,
  defaultZoom: 1,
  rememberZoomPerSite: false,
  siteZoom: {},
  customEngines: [],
  showBookmarksBar: true,
  compactUi: false,
  genieEffect: true,
  restoreWindowGeometry: true,
  windowGeometry: null,
  warnClosingMultipleTabs: true,
  restoreSessionWithoutAsking: false,
  showFullUrl: true,
  selectUrlOnClick: true,
  incognitoSearchEngine: "",
  showHomeButton: true,
  showDownloadsButton: true,
  tabCloseButton: "always",
  tabShape: "rounded",
  minTabWidth: 200,
  middleClickClosesTab: true,
  closeWindowOnLastTab: true,
};

export function useSettings() {
  const [settings, setSettings] = useState<Settings>(FALLBACK_SETTINGS);
  // See `patch` below. Declared up here because the listener reads it.
  const pendingRef = useRef<SettingsPatch | null>(null);
  const inFlightRef = useRef(false);

  useEffect(() => {
    // Whatever is still queued to be sent is laid back over what arrives.
    // Rust broadcasts `settings-changed` for one patch before the next queued
    // one goes out, so that broadcast — which knows nothing of the next — used
    // to undo it on screen: tick two checkboxes quickly and the second flipped
    // back for a moment, then on again.
    const withPending = (incoming: Settings): Settings =>
      pendingRef.current ? { ...incoming, ...pendingRef.current } : incoming;

    getSettings()
      .then((loaded) => setSettings(withPending(loaded)))
      .catch(() => {});

    const unlisten = listen<Settings>("settings-changed", (event) => {
      setSettings(withPending(event.payload));
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  // Tracks whether an `updateSettings` call is currently in flight, plus the
  // latest patch queued behind it. Without this, a caller that patches
  // rapidly (e.g. a Settings range slider firing on every input event while
  // dragging) fires many concurrent `invoke("update_settings")` calls with
  // no ordering guarantee — a later call's response can resolve *before* an
  // earlier one's, so the earlier one's `settings-changed` broadcast lands
  // last and stomps the newer value back to a stale one, visibly
  // flickering/snapping the dragged value backward mid-drag. Serializing
  // persistence calls (still updating local state optimistically and
  // instantly on every patch, only the actual Rust round-trip is
  // sequenced) fixes that without losing responsiveness.
  const patch = useCallback((patchValue: SettingsPatch) => {
    // Optimistic local update — update_settings also broadcasts
    // settings-changed, which reconciles this with the persisted result.
    setSettings((prev) => ({ ...prev, ...patchValue }));

    pendingRef.current = { ...pendingRef.current, ...patchValue };
    if (!inFlightRef.current) {
      flushPending(pendingRef, inFlightRef);
    }
  }, []);

  return { settings, patch };
}
