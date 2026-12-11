import { MutableRefObject, useCallback, useEffect, useRef, useState } from "react";
import { listen } from "../lib/events";
import {
  getSettings,
  Settings,
  SettingsPatch,
  updateSettings,
} from "../lib/ipcApi";

function flushPending(
  pending: MutableRefObject<SettingsPatch | null>,
  inFlight: MutableRefObject<boolean>,
  onRefused: (stored: Settings) => void,
) {
  const next = pending.current;
  if (!next) {
    inFlight.current = false;
    return;
  }
  pending.current = null;
  inFlight.current = true;
  void updateSettings(next)
    .catch(() => getSettings().then(onRefused).catch(() => undefined))
    .finally(() => flushPending(pending, inFlight, onRefused));
}

export const FALLBACK_SETTINGS: Settings = {
  tabLayout: "horizontal",
  sidebarWidth: 160,
  sidebarCollapsed: false,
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
  siteUserAgents: {},
  minimumFontSize: 0,
  clearDataOnExit: false,
  clearDataWhitelist: [],
  translationTargetLang: "ru",
  uiLanguage: "auto",
  translationAutoLanguages: [],
  translationNeverSites: [],
  adblockEnabled: true,
  adblockAutoUpdate: true,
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
  touchpadGestures: true,
  ctrlTabRecentOrder: true,
  defaultZoom: 1,
  rememberZoomPerSite: false,
  siteZoom: {},
  customEngines: [],
  showBookmarksBar: true,
  compactUi: false,
  genieEffect: true,
  mascotSeason: "auto",
  checkForUpdates: true,
  restoreWindowGeometry: true,
  windowGeometry: null,
  warnClosingMultipleTabs: true,
  restoreSessionWithoutAsking: false,
  restoreTabsAwake: false,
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
  interfaceSounds: false,
  interfaceSoundsVolume: 60,
  typingSounds: false,
};

export function useSettings() {
  const [settings, setSettings] = useState<Settings>(FALLBACK_SETTINGS);
  const pendingRef = useRef<SettingsPatch | null>(null);
  const inFlightRef = useRef(false);

  useEffect(() => {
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

  const patch = useCallback((patchValue: SettingsPatch) => {
    setSettings((prev) => ({ ...prev, ...patchValue }));

    pendingRef.current = { ...pendingRef.current, ...patchValue };
    if (!inFlightRef.current) {
      flushPending(pendingRef, inFlightRef, (stored) => setSettings(pendingRef.current ? { ...stored, ...pendingRef.current } : stored));
    }
  }, []);

  return { settings, patch };
}
