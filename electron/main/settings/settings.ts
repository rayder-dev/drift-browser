import { app } from "electron";
import path from "node:path";
import { normalizeHost, normalizeHostList } from "../lib/hosts";
import { readJson, writeJsonDeferred } from "../storage/atomicFile";
import * as secretStore from "../storage/secretStore";

// Port of src-tauri/src/settings/storage.rs. Same file name (settings.json), same camelCase
// keys, same defaults and the same limits, so a settings file moves between the two builds.

export interface TabBudgetRule {
  host: string;
  /** "auto": throttle once over budget; "never": whatever it costs; "always": as soon as it is in the background. */
  policy?: "auto" | "never" | "always";
  cpuPercent?: number | null;
  memoryMb?: number | null;
  /** Whether the site may be throttled while it is actually making sound. */
  throttleWithAudio?: boolean;
}
export interface CustomEngine {
  keyword: string;
  label: string;
  urlTemplate: string;
}
export interface WindowGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
}

export interface Settings {
  tabLayout: "horizontal" | "vertical";
  sidebarWidth: number;
  previewsEnabled: boolean;
  previewWidth: number;
  autoRefreshPreviews: boolean;
  showUrlInPreview: boolean;
  showMemoryUsage: boolean;
  showAudioStatus: boolean;
  previewAnimationSpeedMs: number;
  suspendInactiveTabs: boolean;
  suspendAfterMinutes: number;
  suspendUnderMemoryPressure: boolean;
  tabBudgetEnabled: boolean;
  tabCpuBudgetPercent: number;
  tabMemoryBudgetMb: number;
  tabBudgetRules: TabBudgetRule[];
  restoreLastSessionOnLaunch: boolean;
  searchSuggestionsEnabled: boolean;
  habitSuggestionsEnabled: boolean;
  forceDarkWebContent: boolean;
  customShortcuts: Record<string, string>;
  homepage: string;
  searchEngine: string;
  customSearchUrl: string;
  phishingProtectionEnabled: boolean;
  blockThirdPartyCookies: boolean;
  referrerProtectionEnabled: boolean;
  referrerProtectionAllowlist: string[];
  httpsOnlyMode: boolean;
  httpsOnlyAllowlist: string[];
  webrtcIpProtection: boolean;
  blockCookieBanners: boolean;
  fingerprintProtection: boolean;
  sendGpc: boolean;
  sendDnt: boolean;
  stripTrackingParams: boolean;
  trackingPrevention: "off" | "basic" | "balanced" | "strict";
  approximateLocation: boolean;
  warnInsecureForms: boolean;
  warnLookalikeDomains: boolean;
  warnRiskyDownloads: boolean;
  historyRetentionDays: number;
  indexPageText: boolean;
  forceDarkFollowsTheme: boolean;
  siteUserAgents: Record<string, string>;
  minimumFontSize: number;
  syncEnabled: boolean;
  syncFolder: string;
  syncPassphrase: string;
  syncIntervalMinutes: number;
  clearDataOnExit: boolean;
  clearDataWhitelist: string[];
  translationTargetLang: string;
  uiLanguage: "auto" | "en" | "ru";
  translationAutoLanguages: string[];
  translationNeverSites: string[];
  adblockEnabled: boolean;
  adblockAllowlist: string[];
  turboMode: boolean;
  downloadDir: string;
  askWhereToSave: boolean;
  openDownloadWhenDone: boolean;
  startupMode: "new-tab" | "homepage" | "pages" | "restore-session";
  startupPages: string[];
  openNewTabNextToCurrent: boolean;
  focusTabOpenedFromLink: boolean;
  focusNewBlankTab: boolean;
  blockAutoplay: boolean;
  ctrlTabRecentOrder: boolean;
  defaultZoom: number;
  rememberZoomPerSite: boolean;
  siteZoom: Record<string, number>;
  customEngines: CustomEngine[];
  showBookmarksBar: boolean;
  compactUi: boolean;
  genieEffect: boolean;
  offlineGameBest: number;
  offlineGameSound: boolean;
  restoreWindowGeometry: boolean;
  windowGeometry: WindowGeometry | null;
  warnClosingMultipleTabs: boolean;
  restoreSessionWithoutAsking: boolean;
  showFullUrl: boolean;
  selectUrlOnClick: boolean;
  incognitoSearchEngine: string;
  showHomeButton: boolean;
  showDownloadsButton: boolean;
  showStashButtons: boolean;
  tabCloseButton: "always" | "hover";
  tabShape: "rounded" | "parallelogram" | "capsule" | "trapezoid";
  minTabWidth: number;
  middleClickClosesTab: boolean;
  closeWindowOnLastTab: boolean;
}

/** Two-letter ISO 639-1 code of the OS interface language, or "en". */
function osLanguage(): string {
  const l = app.getLocale().slice(0, 2).toLowerCase();
  return /^[a-z]{2}$/.test(l) ? l : "en";
}

export function defaultSettings(): Settings {
  return {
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
    syncEnabled: false,
    syncFolder: "",
    syncPassphrase: "",
    syncIntervalMinutes: 15,
    clearDataOnExit: false,
    clearDataWhitelist: [],
    translationTargetLang: osLanguage(),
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
    offlineGameBest: 0,
    offlineGameSound: false,
    restoreWindowGeometry: true,
    windowGeometry: null,
    warnClosingMultipleTabs: true,
    restoreSessionWithoutAsking: false,
    showFullUrl: true,
    selectUrlOnClick: true,
    incognitoSearchEngine: "",
    showHomeButton: true,
    showDownloadsButton: true,
    showStashButtons: true,
    tabCloseButton: "always",
    tabShape: "rounded",
    minTabWidth: 200,
    middleClickClosesTab: true,
    closeWindowOnLastTab: true,
  };
}

const ZOOM_MIN = 0.25;
const ZOOM_MAX = 5;
const MIN_TAB_WIDTH_FLOOR = 70;
const BUILTIN_ENGINES = ["google", "duckduckgo", "bing", "yandex", "custom"];
const UI_LANGUAGES = ["auto", "en", "ru"];

/** NaN, infinity or a non-number become `fallback`; anything else is clamped into range. */
function clampFinite(v: unknown, fallback: number, min: number, max: number): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
}
function clampInt(v: unknown, fallback: number, min: number, max: number): number {
  return Math.round(clampFinite(v, fallback, min, max));
}
const isTwoLetter = (s: string) => /^[a-z]{2}$/.test(s);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function normalizeEngines(list: unknown): CustomEngine[] {
  const seen = new Set<string>();
  const out: CustomEngine[] = [];
  for (const raw of Array.isArray(list) ? list : []) {
    if (!isRecord(raw)) continue;
    const keyword = String(raw.keyword ?? "").trim().toLowerCase();
    const template = String(raw.urlTemplate ?? "").trim();
    if (keyword === "" || /\s/.test(keyword)) continue;
    if (BUILTIN_ENGINES.includes(keyword)) continue;
    if (!template.includes("%s")) continue;
    if (seen.has(keyword)) continue;
    seen.add(keyword);
    const label = String(raw.label ?? "").trim();
    out.push({ keyword, label: label === "" ? keyword : label, urlTemplate: template });
  }
  return out;
}

type Handler = (s: Settings, v: unknown) => void;

/** Fields with rules of their own. Every other field is checked against its default's type. */
const SPECIAL: Partial<Record<keyof Settings, Handler>> = {
  tabLayout: (s, v) => {
    if (v === "horizontal" || v === "vertical") s.tabLayout = v;
  },
  sidebarWidth: (s, v) => void (s.sidebarWidth = clampFinite(v, 160, 140, 480)),
  previewWidth: (s, v) => void (s.previewWidth = clampFinite(v, 300, 160, 420)),
  previewAnimationSpeedMs: (s, v) => void (s.previewAnimationSpeedMs = clampInt(v, 400, 0, 2000)),
  suspendAfterMinutes: (s, v) => void (s.suspendAfterMinutes = clampInt(v, 15, 1, 720)),
  tabCpuBudgetPercent: (s, v) => void (s.tabCpuBudgetPercent = clampInt(v, 25, 5, 100)),
  tabMemoryBudgetMb: (s, v) => void (s.tabMemoryBudgetMb = clampInt(v, 700, 100, 8000)),
  tabBudgetRules: (s, v) => {
    s.tabBudgetRules = (Array.isArray(v) ? v : [])
      .filter(isRecord)
      .map((r) => ({
        host: normalizeHost(String(r.host ?? "")),
        policy: r.policy === "never" ? ("never" as const) : r.policy === "always" ? ("always" as const) : ("auto" as const),
        cpuPercent: typeof r.cpuPercent === "number" ? clampInt(r.cpuPercent, 25, 5, 100) : null,
        memoryMb: typeof r.memoryMb === "number" ? clampInt(r.memoryMb, 700, 100, 8000) : null,
        throttleWithAudio: r.throttleWithAudio === true,
      }))
      .filter((r) => r.host !== "");
  },
  customShortcuts: (s, v) => {
    // The accepted actions and key combinations are checked once the shortcut module is ported.
    s.customShortcuts = isRecord(v)
      ? (Object.fromEntries(
          Object.entries(v).filter(([a, c]) => a !== "" && typeof c === "string" && c !== ""),
        ) as Record<string, string>)
      : {};
  },
  homepage: (s, v) => {
    const t = typeof v === "string" ? v.trim() : "";
    s.homepage = t === "" ? "browser://newtab" : t;
  },
  customEngines: (s, v) => void (s.customEngines = normalizeEngines(v)),
  searchEngine: (s, v) => {
    const known = typeof v === "string" && (BUILTIN_ENGINES.includes(v) || s.customEngines.some((e) => e.keyword === v));
    s.searchEngine = known ? (v as string) : "google";
  },
  customSearchUrl: (s, v) => void (s.customSearchUrl = typeof v === "string" ? v.trim() : ""),
  referrerProtectionAllowlist: (s, v) => void (s.referrerProtectionAllowlist = normalizeHostList(strings(v))),
  httpsOnlyAllowlist: (s, v) => void (s.httpsOnlyAllowlist = normalizeHostList(strings(v))),
  trackingPrevention: (s, v) => {
    s.trackingPrevention = v === "off" || v === "basic" || v === "balanced" || v === "strict" ? v : "balanced";
  },
  historyRetentionDays: (s, v) => void (s.historyRetentionDays = clampInt(v, 0, 0, 3650)),
  siteUserAgents: (s, v) => {
    s.siteUserAgents = isRecord(v)
      ? Object.fromEntries(
          Object.entries(v)
            .filter(([h, ua]) => h.trim() !== "" && typeof ua === "string" && ua.trim() !== "")
            .map(([h, ua]) => [normalizeHost(h), ua as string]),
        )
      : {};
  },
  minimumFontSize: (s, v) => void (s.minimumFontSize = v === 0 ? 0 : clampInt(v, 0, 1, 30)),
  syncIntervalMinutes: (s, v) => void (s.syncIntervalMinutes = Math.max(1, clampInt(v, 15, 1, 1_000_000))),
  clearDataWhitelist: (s, v) => void (s.clearDataWhitelist = normalizeHostList(strings(v))),
  translationNeverSites: (s, v) => void (s.translationNeverSites = normalizeHostList(strings(v))),
  translationAutoLanguages: (s, v) => {
    s.translationAutoLanguages = strings(v)
      .map((l) => l.trim().toLowerCase())
      .filter(isTwoLetter);
  },
  uiLanguage: (s, v) => {
    if (typeof v === "string" && UI_LANGUAGES.includes(v)) s.uiLanguage = v as Settings["uiLanguage"];
  },
  translationTargetLang: (s, v) => {
    const l = typeof v === "string" ? v.trim().toLowerCase() : "";
    if (isTwoLetter(l)) s.translationTargetLang = l;
  },
  adblockAllowlist: (s, v) => void (s.adblockAllowlist = normalizeHostList(strings(v))),
  downloadDir: (s, v) => void (s.downloadDir = typeof v === "string" ? v.trim() : ""),
  startupMode: (s, v) => {
    if (v === "new-tab" || v === "homepage" || v === "pages" || v === "restore-session") {
      s.startupMode = v;
      s.restoreLastSessionOnLaunch = v === "restore-session";
    }
  },
  startupPages: (s, v) => void (s.startupPages = strings(v).map((p) => p.trim()).filter((p) => p !== "")),
  defaultZoom: (s, v) => void (s.defaultZoom = clampFinite(v, 1, ZOOM_MIN, ZOOM_MAX)),
  siteZoom: (s, v) => {
    s.siteZoom = isRecord(v)
      ? Object.fromEntries(Object.entries(v).map(([origin, f]) => [origin, clampFinite(f, 1, ZOOM_MIN, ZOOM_MAX)]))
      : {};
  },
  offlineGameBest: (s, v) => void (s.offlineGameBest = clampInt(v, 0, 0, 2 ** 31)),
  windowGeometry: (s, v) => {
    if (isRecord(v) && [v.x, v.y, v.width, v.height].every((n) => typeof n === "number" && Number.isFinite(n))) {
      s.windowGeometry = {
        x: Math.round(v.x as number),
        y: Math.round(v.y as number),
        width: Math.max(0, Math.round(v.width as number)),
        height: Math.max(0, Math.round(v.height as number)),
        maximized: v.maximized === true,
      };
    }
  },
  incognitoSearchEngine: (s, v) => {
    const known = typeof v === "string" && (BUILTIN_ENGINES.includes(v) || s.customEngines.some((e) => e.keyword === v));
    s.incognitoSearchEngine = known ? (v as string) : "";
  },
  tabCloseButton: (s, v) => {
    // "never" was an option once; an old file naming it must still load.
    if (v === "always") s.tabCloseButton = "always";
    else if (v === "hover" || v === "never") s.tabCloseButton = "hover";
  },
  tabShape: (s, v) => {
    if (v === "rounded" || v === "parallelogram" || v === "capsule" || v === "trapezoid") s.tabShape = v;
  },
  minTabWidth: (s, v) => void (s.minTabWidth = clampFinite(v, 200, MIN_TAB_WIDTH_FLOOR, 200)),
};

/** `startupMode` is applied last, so it wins over `restoreLastSessionOnLaunch` in the same patch. */
const LAST: (keyof Settings)[] = ["startupMode"];

/** Applies a partial update to `settings` in place. Unknown keys and wrongly typed values are ignored. */
export function applyPatch(settings: Settings, patch: unknown): void {
  if (!isRecord(patch)) return;
  const defaults = defaultSettings() as unknown as Record<string, unknown>;
  const target = settings as unknown as Record<string, unknown>;
  const keys = Object.keys(patch).filter((k) => k in defaults);
  keys.sort((a, b) => Number(LAST.includes(a as keyof Settings)) - Number(LAST.includes(b as keyof Settings)));
  for (const key of keys) {
    const value = patch[key];
    // A value of the wrong kind is dropped whole, leaving the current setting as it is.
    if (typeof value !== typeof defaults[key]) continue;
    const special = SPECIAL[key as keyof Settings];
    if (special) {
      special(settings, value);
    } else if (value !== null) {
      target[key] = value;
    }
  }
}

/** Settings as read from disk: missing fields take their defaults, then every limit is re-applied. */
export function settingsFromDisk(raw: unknown): Settings {
  const settings = defaultSettings();
  applyPatch(settings, raw);
  return settings;
}

export class SettingsStore {
  private current: Settings;
  private readonly file: string;

  constructor(configDir: string = app.getPath("userData")) {
    this.file = path.join(configDir, "settings.json");
    this.current = settingsFromDisk(readJson(this.file));
    this.current.syncPassphrase = secretStore.open(this.current.syncPassphrase);
  }

  get(): Settings {
    return this.current;
  }

  /** Applies a patch, schedules a save and returns the settings now in effect. */
  update(patch: unknown): Settings {
    const before = { ...this.current };
    applyPatch(this.current, patch);
    this.save();
    for (const fn of this.listeners) fn(this.current, before);
    return this.current;
  }

  private readonly listeners: ((now: Settings, before: Settings) => void)[] = [];

  /** Runs `fn` after every update, with the settings now and as they were just before. */
  onChange(fn: (now: Settings, before: Settings) => void): void {
    this.listeners.push(fn);
  }

  private save(): void {
    // The passphrase goes to disk sealed to this OS account; the copy in memory stays plain.
    writeJsonDeferred(this.file, { ...this.current, syncPassphrase: secretStore.seal(this.current.syncPassphrase) });
  }

  /** The interface language in effect: the chosen one, or for "auto" the system's if we have it. */
  resolvedUiLanguage(): "en" | "ru" {
    const l = this.current.uiLanguage;
    if (l === "ru" || l === "en") return l;
    return app.getLocale().toLowerCase().startsWith("ru") ? "ru" : "en";
  }
}
