import { invoke } from "@ipc/core";
import { getCurrentWindow } from "@ipc/window";
import { OVERLAY_GAP_PX } from "./overlayGap";

export interface TabInfo {
  id: string;
  url: string;
  title: string;
  incognito: boolean;
  renderKey?: string;
}

export const NEW_TAB_URL = "browser://newtab";

export const HISTORY_URL = "browser://history";

export const BOOKMARKS_URL = "browser://bookmarks";

export const DOWNLOADS_URL = "browser://downloads";

export const PLUGINS_URL = "browser://plugins";

export const ADBLOCK_STATS_URL = "browser://adblock-stats";

export const SCREENSHOT_URL = "browser://screenshot";

export const PERMISSIONS_URL = "browser://permissions";

export const SAVED_ARTICLES_URL = "browser://saved-articles";

export const LEGACY_STASHES_URL = "browser://stashes";

export function isInternalPageUrl(url: string): boolean {
  return url.startsWith("browser://");
}

export const SETTINGS_URL = "browser://settings";

export const HIDDEN_URL = "browser://hidden";

export function createTab(
  url?: string,
  incognito?: boolean,
  background?: boolean,
): Promise<TabInfo> {
  return invoke("create_tab", {
    url: url ?? null,
    incognito: incognito ?? null,
    background: background ?? null,
  });
}

export function createSuspendedTab(url: string, title: string, incognito: boolean): Promise<TabInfo> {
  return invoke("create_suspended_tab", { url, title, incognito });
}

export function switchTab(id: string): Promise<void> {
  return invoke("switch_tab", { id });
}

export interface CloseTabResult {
  next: TabInfo | null;
  remaining: number;
  closingWindow: boolean;
}

export function detachTab(id: string, x: number, y: number): Promise<void> {
  return invoke("detach_tab", { id, x, y });
}

export interface WindowTabs {
  tabs: TabInfo[];
  active: string | null;
  startUrl?: string | null;
  pinned?: string[];
  muted?: string[];
  suspensionDisabled?: string[];
}

export function listWindowTabs(): Promise<WindowTabs> {
  return invoke("list_window_tabs");
}

export function closeTab(id: string, next?: string): Promise<CloseTabResult> {
  return invoke("close_tab", { id, next: next ?? null });
}

export function suspendTab(id: string): Promise<void> {
  return invoke("suspend_tab", { id });
}

export function resumeTab(id: string): Promise<void> {
  return invoke("resume_tab", { id });
}

export interface TabThrottle {
  id: string;
  level: number;
}

export function getThrottledTabs(): Promise<TabThrottle[]> {
  return invoke("get_throttled_tabs");
}

export function releaseTabThrottle(id: string): Promise<void> {
  return invoke("release_tab_throttle", { id });
}

export function setTabPinned(id: string, pinned: boolean): Promise<void> {
  return invoke("set_tab_pinned", { id, pinned });
}

export function setTabSuspensionDisabled(id: string, disabled: boolean): Promise<void> {
  return invoke("set_tab_suspension_disabled", { id, disabled });
}

export function setTabMuted(id: string, muted: boolean): Promise<void> {
  return invoke("set_tab_muted", { id, muted });
}

export async function navigateTo(id: string, url: string, httpFallback?: boolean): Promise<void> {
  if (httpFallback) await expectHttpFallback(url).catch(() => undefined);
  return invoke("navigate_to", { id, url });
}

export function expectHttpFallback(url: string): Promise<void> {
  return invoke("expect_http_fallback", { url });
}

export function goBack(id: string): Promise<void> {
  return invoke("go_back", { id });
}

export function goForward(id: string): Promise<void> {
  return invoke("go_forward", { id });
}

export function reloadPage(id: string): Promise<void> {
  return invoke("reload", { id });
}

export function hardReload(id: string): Promise<void> {
  return invoke("hard_reload", { id });
}

export function savePageAs(id: string): Promise<void> {
  return invoke("save_page_as", { id });
}

export interface NavigationHistory {
  currentIndex: number;
  entries: { id: number; url: string; title: string }[];
}

export function getNavigationHistory(id: string): Promise<NavigationHistory> {
  return invoke("cdp_send", { id, method: "Page.getNavigationHistory", params: null });
}

export function goToHistoryEntry(id: string, entryId: number): Promise<void> {
  return invoke("cdp_send", { id, method: "Page.navigateToHistoryEntry", params: { entryId } });
}

export function readClipboardText(): Promise<string | null> {
  return invoke("read_clipboard_text");
}

export function openNewWindow(incognito: boolean, url?: string): Promise<void> {
  return invoke("open_new_window", { incognito, url: url ?? null });
}

export function answerPageDialog(
  id: number,
  answer: { accept: boolean; text?: string; username?: string; password?: string },
): Promise<void> {
  return invoke("answer_page_dialog", {
    id,
    accept: answer.accept,
    text: answer.text ?? null,
    username: answer.username ?? null,
    password: answer.password ?? null,
  });
}

export function stopPage(id: string): Promise<void> {
  return invoke("stop", { id });
}

export function setZoom(id: string, factor: number): Promise<void> {
  return invoke("set_zoom", { id, factor });
}

export function getZoom(id: string): Promise<number> {
  return invoke("get_zoom", { id });
}

export function resetZoom(id: string): Promise<void> {
  return invoke("reset_zoom", { id });
}

export function setInsightPanelOpen(
  open: boolean,
  side?: "left" | "right" | "bottom",
  size?: number,
): Promise<void> {
  return invoke("set_insight_panel_open", { open, side: side ?? null, size: size ?? null });
}

export function insightOpenDevtools(id: string): Promise<void> {
  return invoke("insight_open_devtools", { id });
}

export function insightStartResize(): Promise<void> {
  return invoke("insight_start_resize");
}

export function findInPage(id: string, query: string): Promise<void> {
  return invoke("find_in_page", { id, query });
}

export function findNext(id: string): Promise<void> {
  return invoke("find_next", { id });
}

export function findPrev(id: string): Promise<void> {
  return invoke("find_prev", { id });
}

export function clearFind(id: string): Promise<void> {
  return invoke("clear_find", { id });
}

export function showPrintUI(id: string): Promise<void> {
  return invoke("show_print_ui", { id });
}

export function printToPdf(id: string): Promise<void> {
  return invoke("print_to_pdf", { id });
}

export interface SuggestionsResult {
  history: { url: string; title: string; visitedAt: number }[];
  bookmarks: { id: string; url: string; title: string; createdAt: number }[];
  search: string[];
}

export interface TabMemory {
  id: string;
  bytes: number;
  shared: boolean;
  cpuPercent: number | null;
}

export function getTabMemory(): Promise<TabMemory[]> {
  return invoke("get_tab_memory");
}

export interface BrowserProcess {
  pid: number;
  kind: "browser" | "graphics" | "network" | "interface" | "other";
  bytes: number;
  cpuPercent: number | null;
}

export function getBrowserProcesses(): Promise<BrowserProcess[]> {
  return invoke("get_browser_processes");
}

export function getSuggestions(query: string, tabId?: string | null): Promise<SuggestionsResult> {
  return invoke("get_suggestions", { query, tabId: tabId ?? null });
}

export function listRecentlyClosed(): Promise<TabInfo[]> {
  return invoke("list_recently_closed");
}

export function reopenClosedTab(): Promise<TabInfo | null> {
  return invoke("reopen_closed_tab");
}

export type PermissionKind = "camera" | "microphone" | "geolocation" | "notifications" | "cookies" | "autoplay" | "webgpu";
export type PermissionValue = "allow" | "deny" | "ask";

export function getPermission(origin: string, kind: PermissionKind): Promise<PermissionValue> {
  return invoke("get_permission", { origin, kind });
}

export function setPermission(origin: string, kind: PermissionKind, value: PermissionValue, tabId?: string): Promise<void> {
  return invoke("set_permission", { origin, kind, value, tabId });
}

export function listPermissions(origin: string): Promise<Partial<Record<PermissionKind, PermissionValue>>> {
  return invoke("list_permissions", { origin });
}

export function listAllPermissions(): Promise<[string, Partial<Record<PermissionKind, PermissionValue>>][]> {
  return invoke("list_all_permissions");
}

export function removePermission(origin: string, kind: PermissionKind): Promise<void> {
  return invoke("remove_permission", { origin, kind });
}

export function removeAllPermissionsForOrigin(origin: string): Promise<void> {
  return invoke("remove_all_permissions_for_origin", { origin });
}

export function respondToPermission(requestId: string, allow: boolean, remember: boolean): Promise<void> {
  return invoke("respond_to_permission", { requestId, allow, remember });
}

export interface SiteData {
  host: string;
  cookies: number;
  bytes: number;
  persistent: number;
}

export interface SiteCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number | null;
  secure: boolean;
  httpOnly: boolean;
}

export function listSiteData(): Promise<SiteData[]> {
  return invoke("list_site_data");
}

export function listSiteCookies(host: string, tabId?: string): Promise<SiteCookie[]> {
  return invoke("list_site_cookies", { host, tabId });
}

export function requestSiteStorageEstimate(host: string): Promise<void> {
  return invoke("request_site_storage_estimate", { host });
}

export function openSiteAsApp(url: string, title?: string): Promise<void> {
  return invoke("open_site_as_app", { url, title });
}

export function createSiteAppShortcut(url: string, title?: string): Promise<string> {
  return invoke("create_site_app_shortcut", { url, title });
}

export function requestSiteStorageClear(host: string): Promise<void> {
  return invoke("request_site_storage_clear", { host });
}

export function deleteSiteCookie(host: string, name: string, path: string, domain?: string): Promise<boolean> {
  return invoke("delete_site_cookie", { host, name, path, domain });
}

export function saveSiteCookie(cookie: {
  domain: string;
  name: string;
  value: string;
  path: string;
  expires: number | null;
  secure: boolean;
  httpOnly: boolean;
}): Promise<void> {
  return invoke("save_site_cookie", {
    domain: cookie.domain,
    name: cookie.name,
    value: cookie.value,
    path: cookie.path,
    expires: cookie.expires,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
  });
}

export function clearSiteCookies(host: string, withParents = false, tabId?: string): Promise<number> {
  return invoke("clear_site_cookies", { host, withParents, tabId });
}

export function clearSiteData(origin: string): Promise<void> {
  return invoke("clear_site_data", { origin });
}

export interface Profile {
  id: string;
  name: string;
  color: string;
}

export function listProfiles(): Promise<Profile[]> {
  return invoke("list_profiles");
}

export function getActiveProfile(): Promise<string> {
  return invoke("get_active_profile");
}

export function createProfile(name: string): Promise<Profile> {
  return invoke("create_profile", { name });
}

export function renameProfile(id: string, name: string): Promise<void> {
  return invoke("rename_profile", { id, name });
}

export function removeProfile(id: string): Promise<void> {
  return invoke("remove_profile", { id });
}

export function sessionFlushed(): Promise<void> {
  return invoke("session_flushed");
}

export function switchProfile(id: string): Promise<void> {
  return invoke("switch_profile", { id });
}

export type PluginPermission =
  | "tabs"
  | "active_tab"
  | "storage"
  | "network"
  | "tabs_snapshot"
  | "tabs_open"
  | "tabs_close"
  | "ui"
  | "legacy_stashes"
  | "bookmarks_read"
  | "bookmarks_write"
  | "history_read"
  | "history_write"
  | "downloads_read"
  | "downloads_control"
  | "notifications"
  | "context_menu";

export interface PluginUiCommand {
  id: string;
  title: string;
  takesText: boolean;
  titles: Record<string, string>;
}

export interface PluginUiEntry {
  page: string | null;
  toolbarButton: { icon: string | null; title: string; titles: Record<string, string> } | null;
  extraButtons?: {
    command: string;
    icon: string | null;
    title: string;
    titles: Record<string, string>;
  }[];
  commands: PluginUiCommand[];
}

export interface PluginManifest {
  id: string;
  name: string;
  names?: Record<string, string>;
  version: string;
  description: string;
  descriptions?: Record<string, string>;
  author: string;
  minBrowserVersion: string | null;
  permissions: PluginPermission[];
  background: { script: string } | null;
  contentScripts: { matches: string[]; js: string[]; runAt: "document_start" | "document_end" }[];
  icon: string | null;
  ui?: PluginUiEntry | null;
}

export interface InstalledPlugin {
  manifest: PluginManifest;
  enabled: boolean;
  grantedPermissions: PluginPermission[];
}

export function listPlugins(): Promise<InstalledPlugin[]> {
  return invoke("list_plugins");
}

export interface AvailablePlugin {
  repo: string;
  tag: string;
  manifest: PluginManifest;
}

export function listAvailablePlugins(refresh: boolean): Promise<AvailablePlugin[]> {
  return invoke("list_available_plugins", { refresh });
}

export function installAvailablePlugin(repo: string): Promise<InstalledPlugin> {
  return invoke("install_available_plugin", { repo });
}

export function setPluginEnabled(id: string, enabled: boolean): Promise<InstalledPlugin> {
  return invoke("set_plugin_enabled", { id, enabled });
}

export function uninstallPlugin(id: string): Promise<void> {
  return invoke("uninstall_plugin", { id });
}

export interface PluginButtonView {
  command: string;
  placement: "toolbar" | "tabsStart";
  action: "command" | "popup" | "view";
  title: string;
  titles: Record<string, string>;
  icon: string | null;
  disabled: boolean;
  hidden: boolean;
}

export interface PluginUi {
  pluginId: string;
  pluginName: string;
  hasPage: boolean;
  button: PluginButtonView | null;
  extraButtons: PluginButtonView[];
  commands: PluginUiCommand[];
  paletteItems: { id: string; label: string; sublabel: string }[];
}

export function listPluginUi(): Promise<PluginUi[]> {
  return invoke("list_plugin_ui");
}

export function runPluginCommand(
  pluginId: string,
  commandId: string,
  text?: string,
): Promise<void> {
  return invoke("run_plugin_command", { pluginId, commandId, text: text ?? null });
}

export function pluginFrontendReply(requestId: string, response: unknown): Promise<void> {
  return invoke("plugin_frontend_reply", { requestId, response });
}

export function pluginFileUrl(pluginId: string, file: string): string {
  if ((window as { __drift?: unknown }).__drift) return `drift-plugin://app/${pluginId}/${file}`;
  return `http://drift-plugin.localhost/${pluginId}/${file}`;
}

export interface PluginPageInfo {
  id: string;
  name: string;
  names: Record<string, string>;
  page: string;
  icon: string | null;
}

export function pluginPageInfo(): Promise<PluginPageInfo> {
  return invoke("plugin_page_info");
}

export function pluginPageStorageGet(key: string): Promise<unknown> {
  return invoke("plugin_page_storage_get", { key });
}

export function pluginPageSend(message: unknown): Promise<unknown> {
  return invoke("plugin_page_send", { message });
}

export function openPluginPopup(pluginId: string): Promise<void> {
  return invoke("plugin_open_popup", { pluginId });
}

export function closePluginPopup(): Promise<void> {
  return invoke("plugin_close_popup");
}

export function minimizeWindow(): Promise<void> {
  return invoke("minimize_window");
}

export function toggleMaximizeWindow(): Promise<void> {
  return getCurrentWindow().toggleMaximize();
}

export function closeWindow(): Promise<void> {
  return getCurrentWindow().close();
}

export function getBlockedCount(): Promise<number> {
  return invoke("get_blocked_count");
}

export function getTabBlockedCount(id: string): Promise<number> {
  return invoke("get_tab_blocked_count", { id });
}

export interface TrackerCount {
  host: string;
  count: number;
}

export function getTabBlockedHosts(id: string): Promise<TrackerCount[]> {
  return invoke("get_tab_blocked_hosts", { id });
}

export interface SiteBlockedStats {
  site: string;
  total: number;
  topTrackers: TrackerCount[];
}

export function getAdblockSiteStats(): Promise<SiteBlockedStats[]> {
  return invoke("get_adblock_site_stats");
}

export function clearAdblockStats(): Promise<void> {
  return invoke("clear_adblock_stats");
}

export function captureScreenshot(id: string): Promise<string> {
  return invoke("capture_screenshot", { id });
}

export function startAreaScreenshot(): Promise<void> {
  return invoke("start_area_screenshot");
}

export function captureAreaScreenshot(id: string, area: { x: number; y: number; width: number; height: number }): Promise<void> {
  return invoke("capture_area_screenshot", { id, ...area });
}

export interface WindowLayers {
  width: number;
  height: number;
  layers: { dataUrl: string; x: number; y: number; width: number; height: number }[];
}
export function captureWindowLayers(): Promise<WindowLayers> {
  return invoke("capture_window_layers");
}

export function takePendingScreenshot(): Promise<string | null> {
  return invoke("take_pending_screenshot");
}

export function saveScreenshot(dataUrl: string): Promise<boolean> {
  return invoke("save_screenshot", { dataUrl });
}

export interface CaptureTile {
  dataUrl: string;
  y: number;
}

export interface FullPageCapture {
  tiles: CaptureTile[];
  pageWidth: number;
  pageHeight: number;
  viewportHeight: number;
  devicePixelRatio: number;
}

export function captureFullPageScreenshot(id: string): Promise<FullPageCapture> {
  return invoke("capture_full_page_screenshot", { id });
}

export function stashScreenshot(dataUrl: string): Promise<void> {
  return invoke("stash_screenshot", { dataUrl });
}

export type TabLayout = "horizontal" | "vertical";

export type BudgetPolicy = "auto" | "never" | "always";

export interface TabBudgetRule {
  host: string;
  policy: BudgetPolicy;
  cpuPercent: number | null;
  memoryMb: number | null;
  throttleWithAudio: boolean;
}

export interface Settings {
  tabLayout: TabLayout;
  sidebarWidth: number;
  sidebarCollapsed: boolean;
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
  syncEnabled: boolean;
  syncFolder: string;
  syncPassphrase: string;
  syncIntervalMinutes: number;
  blockCookieBanners: boolean;
  fingerprintProtection: boolean;
  sendGpc: boolean;
  sendDnt: boolean;
  stripTrackingParams: boolean;
  trackingPrevention: TrackingPrevention;
  approximateLocation: boolean;
  warnInsecureForms: boolean;
  warnLookalikeDomains: boolean;
  warnRiskyDownloads: boolean;
  historyRetentionDays: number;
  siteUserAgents: Record<string, string>;
  minimumFontSize: number;
  indexPageText: boolean;
  clearDataOnExit: boolean;
  clearDataWhitelist: string[];
  translationTargetLang: string;
  uiLanguage: string;
  translationAutoLanguages: string[];
  translationNeverSites: string[];
  adblockEnabled: boolean;
  adblockAutoUpdate: boolean;
  adblockAllowlist: string[];
  turboMode: boolean;

  downloadDir: string;
  askWhereToSave: boolean;
  openDownloadWhenDone: boolean;

  startupMode: StartupMode;
  startupPages: string[];

  openNewTabNextToCurrent: boolean;
  focusTabOpenedFromLink: boolean;
  focusNewBlankTab: boolean;
  blockAutoplay: boolean;
  touchpadGestures: boolean;
  ctrlTabRecentOrder: boolean;

  defaultZoom: number;
  rememberZoomPerSite: boolean;
  siteZoom: Record<string, number>;

  customEngines: CustomEngine[];

  showBookmarksBar: boolean;
  compactUi: boolean;
  genieEffect: boolean;
  mascotSeason: MascotSeason;
  checkForUpdates: boolean;

  restoreWindowGeometry: boolean;
  windowGeometry: WindowGeometry | null;
  warnClosingMultipleTabs: boolean;
  restoreSessionWithoutAsking: boolean;
  restoreTabsAwake: boolean;

  showFullUrl: boolean;
  selectUrlOnClick: boolean;
  incognitoSearchEngine: string;

  showHomeButton: boolean;
  showDownloadsButton: boolean;
  tabCloseButton: TabCloseButton;
  tabShape: TabShape;
  minTabWidth: number;
  middleClickClosesTab: boolean;
  closeWindowOnLastTab: boolean;
  interfaceSounds: boolean;
  interfaceSoundsVolume: number;
  typingSounds: boolean;
}

export type TabCloseButton = "always" | "hover";

export type TabShape =
  | "rounded"
  | "parallelogram"
  | "capsule"
  | "trapezoid"
  | "underline"
  | "tiles"
  | "ear"
  | "chips"
  | "notched"
  | "glass"
  | "wave";

export interface WindowGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
}

export type StartupMode = "new-tab" | "homepage" | "pages" | "restore-session";
export type MascotSeason = "auto" | "standard" | "winter" | "spring" | "summer" | "autumn";

export interface CustomEngine {
  keyword: string;
  label: string;
  urlTemplate: string;
}

export type SettingsPatch = Partial<Settings>;

export type TrackingPrevention = "off" | "basic" | "balanced" | "strict";

export function takeLaunchUrl(): Promise<string | null> {
  return invoke("take_launch_url");
}

export function getSettings(): Promise<Settings> {
  return invoke("get_settings");
}

export function updateSettings(patch: SettingsPatch): Promise<Settings> {
  return invoke("update_settings", { patch });
}

export function requestThumbnail(id: string): Promise<void> {
  return invoke("request_thumbnail", { id });
}

export interface AudibleTab {
  id: string;
  title: string;
  url: string;
  playing: boolean;
  muted: boolean;
  incognito: boolean;
}

export function listAudibleTabs(): Promise<AudibleTab[]> {
  return invoke("list_audible_tabs");
}

export function goToTab(id: string): Promise<void> {
  return invoke("go_to_tab", { id });
}

export function setTabPlaying(id: string, playing: boolean): Promise<void> {
  return invoke("set_tab_playing", { id, playing });
}

export function requestPictureInPicture(id: string): Promise<void> {
  return invoke("request_picture_in_picture", { id });
}

export function resetTabToNewtab(id: string): Promise<void> {
  return invoke("reset_tab_to_newtab", { id });
}

export function setWebviewVisible(id: string, visible: boolean): Promise<void> {
  return invoke("set_webview_visible", { id, visible });
}

export interface ContentOverlayRect {
  extraTop: number;
  top: number;
  left: number;
  right: number;
  radius: number;
}

let contentOverlaySeq = Date.now();

export function setRailExpanded(expanded: boolean): Promise<void> {
  return invoke("set_rail_expanded", { expanded });
}

export function setChromeRaised(raised: boolean): Promise<void> {
  return invoke("set_chrome_raised", { raised });
}

export function setBookmarksBarShown(shown: boolean): Promise<void> {
  return invoke("set_bookmarks_bar_shown", { shown });
}

export function setCornerColor(color: string): Promise<void> {
  return invoke("set_corner_color", { color });
}

export function setContentOverlay(id: string, rect: ContentOverlayRect): Promise<void> {
  contentOverlaySeq += 1;
  return invoke("set_content_overlay", {
    id,
    seq: contentOverlaySeq,
    extraTop: rect.extraTop,
    top: rect.top,
    left: rect.left,
    right: rect.right,
    radius: rect.radius,
  });
}

export interface OverlayRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function showOverlay(kind: string, rect: OverlayRect, payload?: unknown): Promise<void> {
  const top =
    rect.top + rect.height > window.innerHeight
      ? Math.max(window.innerHeight - rect.height - OVERLAY_GAP_PX, OVERLAY_GAP_PX)
      : rect.top;
  const sidebarRight = document.querySelector("[data-sidebar]")?.getBoundingClientRect().right ?? 0;
  const left =
    rect.left < sidebarRight
      ? Math.max(Math.min(sidebarRight + OVERLAY_GAP_PX, window.innerWidth - rect.width - OVERLAY_GAP_PX), 0)
      : rect.left;
  return invoke("show_overlay", {
    kind,
    left,
    top,
    width: rect.width,
    height: rect.height,
    payload: payload ?? null,
  });
}

export interface TranslationProgress {
  tabId: string;
  stage: string;
  percent?: number;
  message?: string;
}

export interface TranslationPlan {
  source: string | null;
  target: string;
  sameLanguage: boolean;
  supported: boolean;
  downloaded: boolean;
}

export function planTranslation(id: string): Promise<TranslationPlan> {
  return invoke("plan_translation", { id });
}

export interface TranslationModel {
  from: string;
  to: string;
  downloaded: boolean;
  sizeBytes: number;
}

export function listTranslationModels(): Promise<TranslationModel[]> {
  return invoke("list_translation_models");
}

export function translateText(text: string, target?: string): Promise<string> {
  return invoke("translate_text", { text, target: target ?? null });
}

export function translationCacheStats(): Promise<[number, number, number]> {
  return invoke("translation_cache_stats");
}

export function clearTranslationCache(): Promise<void> {
  return invoke("clear_translation_cache");
}

export function removeTranslationModel(source: string, target: string): Promise<boolean> {
  return invoke("remove_translation_model", { source, target });
}

export function translatePage(id: string, source: string, target: string): Promise<number> {
  return invoke("translate_page", { id, source, target });
}

export function revertTranslation(id: string): Promise<void> {
  return invoke("revert_translation", { id });
}

export interface PagePalette {
  bgApp: string;
  bgPanel: string;
  text: string;
  textSecondary: string;
  border: string;
  accent: string;
  onAccent: string;
}

export function setPageTheme(palette: PagePalette): Promise<void> {
  return invoke("set_page_theme", { palette });
}

export function navigateInternal(page: "hidden" | "bookmarks"): Promise<void> {
  return invoke("navigate_internal", { page });
}

export function resetHiddenBookmarks(): Promise<void> {
  return invoke("reset_hidden_bookmarks");
}

export function hideOverlay(): Promise<void> {
  return invoke("hide_overlay");
}

export function hideOverlayIf(kind: string): Promise<void> {
  return invoke("hide_overlay_if", { kind });
}

export function resizeOverlay(width: number, height: number, growLeft = false, top?: number): Promise<void> {
  return invoke("resize_overlay", { width, height, growLeft, top: top ?? null });
}

export interface HistoryEntry {
  url: string;
  title: string;
  visitedAt: number;
}

export function getHistory(query?: string, limit?: number, offset?: number): Promise<HistoryEntry[]> {
  return invoke("get_history", { query: query ?? null, limit: limit ?? null, offset: offset ?? null });
}

export function clearHistory(): Promise<void> {
  return invoke("clear_history");
}

export function removeHistoryEntry(url: string): Promise<boolean> {
  return invoke("remove_history_entry", { url });
}

export function removeHistoryVisit(url: string, visitedAt: number): Promise<boolean> {
  return invoke("remove_history_visit", { url, visitedAt });
}

export interface BackupSummary {
  files: number;
  bytes: number;
}

export interface BackupManifest {
  createdAt: number;
  appVersion: string;
  profileName: string;
  fileCount: number;
}

export interface BackupPreview {
  path: string;
  manifest: BackupManifest;
}

export interface BackupRestored {
  manifest: BackupManifest;
  files: number;
  rollback: string;
}

export function profileBackupSummary(): Promise<BackupSummary> {
  return invoke("profile_backup_summary");
}

export function exportProfileBackup(password: string): Promise<string | null> {
  return invoke("export_profile_backup", { password });
}

export function inspectProfileBackup(password: string): Promise<BackupPreview | null> {
  return invoke("inspect_profile_backup", { password });
}

export function restoreProfileBackup(path: string, password: string): Promise<BackupRestored> {
  return invoke("restore_profile_backup", { path, password });
}

export interface StoredImage {
  url: string;
  x: number;
  y: number;
}

export function getNewTabWallpaper(): Promise<StoredImage | null> {
  return invoke("get_newtab_wallpaper");
}

export function setNewTabWallpaper(): Promise<boolean> {
  return invoke("set_newtab_wallpaper");
}

export function setNewTabWallpaperPosition(x: number, y: number): Promise<void> {
  return invoke("set_newtab_wallpaper_position", { x, y });
}

export function restoreNewTabWallpaper(): Promise<void> {
  return invoke("restore_newtab_wallpaper");
}

export function clearNewTabWallpaper(): Promise<void> {
  return invoke("clear_newtab_wallpaper");
}

export function getProfileAvatar(id: string): Promise<StoredImage | null> {
  return invoke("get_profile_avatar", { id });
}

export function setProfileAvatar(id: string): Promise<boolean> {
  return invoke("set_profile_avatar", { id });
}

export function setProfileAvatarPosition(id: string, x: number, y: number): Promise<void> {
  return invoke("set_profile_avatar_position", { id, x, y });
}

export function restoreProfileAvatar(id: string): Promise<void> {
  return invoke("restore_profile_avatar", { id });
}

export function clearProfileAvatar(id: string): Promise<void> {
  return invoke("clear_profile_avatar", { id });
}

export function exportHistory(): Promise<void> {
  return invoke("export_history");
}

export function importHistory(): Promise<number> {
  return invoke("import_history");
}

export interface ShortcutSite {
  url: string;
  label: string;
  pinned: boolean;
}

export function getNewTabShortcuts(limit: number): Promise<ShortcutSite[]> {
  return invoke("get_new_tab_shortcuts", { limit });
}

export function addNewTabShortcut(url: string, label: string): Promise<void> {
  return invoke("add_new_tab_shortcut", { url, label });
}

export function removeNewTabShortcut(url: string): Promise<void> {
  return invoke("remove_new_tab_shortcut", { url });
}

export interface BookmarkFolder {
  id: string;
  name: string;
  createdAt: number;
  hidden?: boolean;
}

export function getBookmarkFolders(): Promise<BookmarkFolder[]> {
  return invoke("get_bookmark_folders");
}

export function createBookmarkFolder(name: string, hidden = false): Promise<BookmarkFolder> {
  return invoke("create_bookmark_folder", { name, hidden });
}

export function setBookmarkFolderHidden(id: string, hidden: boolean): Promise<void> {
  return invoke("set_bookmark_folder_hidden", { id, hidden });
}

export function renameBookmarkFolder(id: string, name: string): Promise<void> {
  return invoke("rename_bookmark_folder", { id, name });
}

export function deleteBookmarkFolder(id: string): Promise<void> {
  return invoke("delete_bookmark_folder", { id });
}

export function setBookmarkFolder(urls: string[], folderId: string | null): Promise<Bookmark[]> {
  return invoke("set_bookmark_folder", { urls, folderId });
}

export interface Bookmark {
  id: string;
  url: string;
  title: string;
  createdAt: number;
  folderId?: string | null;
  hidden?: boolean;
}

export function getBookmarks(): Promise<Bookmark[]> {
  return invoke("get_bookmarks");
}

export function addBookmark(url: string, title: string): Promise<Bookmark[]> {
  return invoke("add_bookmark", { url, title });
}

export function removeBookmark(url: string): Promise<Bookmark[]> {
  return invoke("remove_bookmark", { url });
}

export function removeBookmarks(urls: string[]): Promise<Bookmark[]> {
  return invoke("remove_bookmarks", { urls });
}

export interface HiddenLockStatus {
  enabled: boolean;
  unlocked: boolean;
}

export function getHiddenLockStatus(): Promise<HiddenLockStatus> {
  return invoke("get_hidden_lock_status");
}

export function unlockHiddenBookmarks(password: string): Promise<boolean> {
  return invoke("unlock_hidden_bookmarks", { password });
}

export function lockHiddenBookmarks(): Promise<void> {
  return invoke("lock_hidden_bookmarks");
}

export interface AppLockStatus {
  enabled: boolean;
  unlocked: boolean;
  file?: string;
}

export function getAppLockStatus(): Promise<AppLockStatus> {
  return invoke("get_app_lock_status");
}

export function unlockApp(password: string): Promise<boolean> {
  return invoke("unlock_app", { password });
}

export function setAppLockPassword(current: string | null, next: string | null): Promise<void> {
  return invoke("set_app_lock_password", { current, next });
}

export function setHiddenLockPassword(current: string | null, next: string | null): Promise<void> {
  return invoke("set_hidden_lock_password", { current, next });
}

export function renameBookmark(url: string, title: string): Promise<Bookmark[]> {
  return invoke("rename_bookmark", { url, title });
}

export function setBookmarksHidden(urls: string[], hidden: boolean): Promise<Bookmark[]> {
  return invoke("set_bookmarks_hidden", { urls, hidden });
}

export function exportBookmarks(): Promise<void> {
  return invoke("export_bookmarks");
}

export function importBookmarks(): Promise<number> {
  return invoke("import_bookmarks");
}

export type DownloadState = "inProgress" | "paused" | "interrupted" | "completed" | "failed" | "cancelled";

export interface DownloadEntry {
  id: string;
  url: string;
  filename: string;
  path: string;
  state: DownloadState;
  startedAt: number;
  receivedBytes: number;
  totalBytes: number | null;
  supportsRange: boolean | null;
  byEngine?: boolean;
  risk?: "disguised" | "program" | "image" | "insecure" | null;
  source?: DownloadSource;
  error?: string | null;
  detail?: string | null;
  note?: string | null;
  pageUrl?: string | null;
}

export type DownloadSource = "direct" | "hls" | "dash" | "page";

export function getDownloads(): Promise<DownloadEntry[]> {
  return invoke("get_downloads");
}

export function clearDownloads(): Promise<void> {
  return invoke("clear_downloads");
}

export function removeDownload(id: string): Promise<void> {
  return invoke("remove_download", { id });
}

export function cancelDownload(id: string): Promise<void> {
  return invoke("cancel_download", { id });
}

export function pauseDownload(id: string): Promise<void> {
  return invoke("pause_download", { id });
}

export function resumeDownload(id: string): Promise<void> {
  return invoke("resume_download", { id });
}

export function showDownloadInFolder(path: string): Promise<void> {
  return invoke("show_download_in_folder", { path });
}

export type MediaKind = "direct" | "hls" | "dash";

export interface MediaCandidate {
  id: string;
  url: string;
  kind: MediaKind;
  contentType: string;
  size: number | null;
  pageUrl: string;
  detectedAt: number;
}

export interface MediaVariant {
  url: string;
  label: string;
  bandwidth: number;
  height: number | null;
}

export interface MediaProbe {
  protection: "drm" | "unsupported" | null;
  variants: MediaVariant[];
}

export function getTabMedia(tabId: string): Promise<MediaCandidate[]> {
  return invoke("get_tab_media", { tabId });
}

export function probeMedia(tabId: string, candidateId: string): Promise<MediaProbe> {
  return invoke("probe_media", { tabId, candidateId });
}

export interface StartMediaDownload {
  tabId: string;
  candidateId?: string;
  variantUrl?: string;
  page?: boolean;
  pageUrl?: string;
  title?: string;
  incognito?: boolean;
}

export function startMediaDownload(request: StartMediaDownload): Promise<string> {
  return invoke("start_media_download", { request });
}

export interface SplitPane {
  tabId: string;
  leftFrac: number;
  topFrac: number;
  widthFrac: number;
  heightFrac: number;
}

export function setSplitPanes(panes: SplitPane[]): Promise<void> {
  return invoke("set_split_panes", { panes });
}

export function parkSplitPanes(parked: boolean): Promise<void> {
  return invoke("park_split_panes", { parked });
}

export function clearSplitPanes(): Promise<void> {
  return invoke("clear_split_panes");
}

export interface TabGroup {
  id: string;
  name: string;
  color: string;
  collapsed: boolean;
  tabIds: string[];
}

export function listTabGroups(): Promise<TabGroup[]> {
  return invoke("list_tab_groups");
}

export function saveTabGroups(groups: TabGroup[]): Promise<void> {
  return invoke("save_tab_groups", { groups });
}

export interface WorkspaceGroupData {
  id: string;
  name: string;
  color: string;
  collapsed: boolean;
}

export interface WorkspaceTab {
  url: string;
  title: string;
  pinned: boolean;
  groupId: string | null;
}

export interface Session {
  savedAt: number;
  tabs: WorkspaceTab[];
  groups: WorkspaceGroupData[];
}

export function saveSession(tabs: WorkspaceTab[], groups: WorkspaceGroupData[]): Promise<void> {
  return invoke("save_session", { tabs, groups });
}

export function getLastSession(): Promise<Session | null> {
  return invoke("get_last_session");
}

export function clearSession(): Promise<void> {
  return invoke("clear_session");
}

export type ReadingBlock =
  | { type: "heading"; level: number; text: string }
  | { type: "paragraph"; text: string }
  | { type: "listItem"; text: string }
  | { type: "quote"; text: string }
  | { type: "image"; src: string; alt: string };

export interface ReadingModeContent {
  tabId: string;
  title: string;
  siteName: string;
  blocks: ReadingBlock[];
}

export function openReadingMode(id: string): Promise<void> {
  return invoke("open_reading_mode", { id });
}

export function closeReadingMode(): Promise<void> {
  return invoke("close_reading_mode");
}

export interface SavedArticle {
  id: string;
  url: string;
  title: string;
  siteName: string;
  blocks: ReadingBlock[];
  note: string;
  savedAt: number;
}

export function saveArticle(
  url: string,
  title: string,
  siteName: string,
  blocks: ReadingBlock[],
): Promise<SavedArticle> {
  return invoke("save_article", { url, title, siteName, blocks });
}

export function listSavedArticles(): Promise<SavedArticle[]> {
  return invoke("list_saved_articles");
}

export function isArticleSaved(url: string): Promise<boolean> {
  return invoke("is_article_saved", { url });
}

export function removeSavedArticle(id: string): Promise<void> {
  return invoke("remove_saved_article", { id });
}

export function updateSavedArticleNote(id: string, note: string): Promise<SavedArticle | null> {
  return invoke("update_saved_article_note", { id, note });
}

export function pickDownloadDir(): Promise<string | null> {
  return invoke("pick_download_dir");
}

export interface SyncStatus {
  deviceId: string;
  lastSyncAt: number;
}

export interface SyncReport {
  at: number;
  peers: number;
  unreadable: number;
  bookmarksAdded: number;
  bookmarksRemoved: number;
  foldersAdded: number;
  historyAdded: number;
}

export type LinkStatus = "ok" | "gone" | "unclear" | "unreachable";

export interface LinkCheckResult {
  id: string;
  url: string;
  title: string;
  status: LinkStatus;
  httpStatus: number | null;
}

export function checkBookmarkLinks(): Promise<LinkCheckResult[]> {
  return invoke("check_bookmark_links");
}

export interface Feed {
  url: string;
  title: string;
}

export function getPageFeeds(id: string): Promise<Feed[]> {
  return invoke("get_page_feeds", { id });
}

export interface TabMediaSettings {
  rate: number | null;
  volume: number | null;
}

export function getTabMediaSettings(id: string): Promise<TabMediaSettings> {
  return invoke("get_tab_media_settings", { id });
}

export function setTabPlaybackRate(id: string, rate: number | null): Promise<void> {
  return invoke("set_tab_playback_rate", { id, rate });
}

export function setTabVolume(id: string, volume: number | null): Promise<void> {
  return invoke("set_tab_volume", { id, volume });
}

export function setTabAutoReload(id: string, intervalSeconds: number | null): Promise<void> {
  return invoke("set_tab_auto_reload", { id, intervalSeconds });
}

export function getTabAutoReload(id: string): Promise<number | null> {
  return invoke("get_tab_auto_reload", { id });
}

export function runBookmarklet(tabId: string, bookmarkId: string): Promise<void> {
  return invoke("run_bookmarklet", { tabId, bookmarkId });
}

export function isBookmarklet(url: string): boolean {
  // eslint-disable-next-line no-control-regex
  const flat = url.replace(/^[\u0000- ]+/, "").replace(/[\t\n\r]/g, "");
  return flat.slice(0, 11).toLowerCase() === "javascript:";
}

export interface PageTextHit {
  url: string;
  title: string;
  snippet: string;
  indexedAt: number;
}

export function searchPageText(query: string, limit = 50): Promise<PageTextHit[]> {
  return invoke("search_page_text", { query, limit });
}

export function clearPageTextIndex(): Promise<void> {
  return invoke("clear_page_text_index");
}

export function getSyncStatus(): Promise<SyncStatus> {
  return invoke("get_sync_status");
}

export function syncNow(): Promise<SyncReport> {
  return invoke("sync_now");
}

export function pickSyncFolder(): Promise<string | null> {
  return invoke("pick_sync_folder");
}

export type ClearDataKind = "history" | "downloads" | "cookies" | "cache" | "site-data";
export type ClearDataRange = "hour" | "day" | "week" | "month" | "all";

export function clearBrowsingData(
  kinds: ClearDataKind[],
  range: ClearDataRange,
): Promise<void> {
  return invoke("clear_browsing_data", { kinds, range });
}

export interface ImportSource {
  id: string;
  label: string;
  count: number;
}

export function listImportSources(): Promise<ImportSource[]> {
  return invoke("list_import_sources");
}

export interface BrowserImportResult {
  bookmarks: number;
  history: number;
}

export function importFromBrowser(source: string): Promise<BrowserImportResult> {
  return invoke("import_from_browser", { source });
}

export function saveWindowGeometry(): Promise<void> {
  return invoke("save_window_geometry");
}

export function signalChromeReady(): Promise<void> {
  return invoke("chrome_ready");
}

export function makeDefaultBrowser(): Promise<void> {
  return invoke("make_default_browser");
}

export interface AboutInfo {
  name: string;
  version: string;
  official: boolean;
  arch: string;
  electron: string;
  chromium: string;
  node: string;
  v8: string;
  os: string;
}

export function getAboutInfo(): Promise<AboutInfo> {
  return invoke("get_about_info");
}

export type UpdateState =
  | { kind: "unavailable" }
  | { kind: "off" }
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "up-to-date" }
  | { kind: "downloading"; version: string; percent: number }
  | { kind: "ready"; version: string }
  | { kind: "error"; message: string };

export function getUpdateState(): Promise<UpdateState> {
  return invoke("get_update_state");
}

export function openLicenses(): Promise<void> {
  return invoke("open_licenses");
}

export function checkForUpdatesNow(): Promise<void> {
  return invoke("check_for_updates_now");
}

export function installUpdateNow(): Promise<void> {
  return invoke("install_update_now");
}

export function getDefaultBrowser(): Promise<boolean> {
  return invoke("get_default_browser");
}

export function endTabProcess(id: string): Promise<void> {
  return invoke("end_tab_process", { id });
}

export interface ThemeInfo {
  format: number;
  id: string;
  name: { en: string; ru: string };
  description: { en: string; ru: string };
  mode: "dark" | "light";
  palette: { panel: string; text: string; accent: string };
  accentByTime: { from: string; to: string; accent: string }[];
  motion: { en: string; ru: string }[];
  scene: string | null;
  wallpaper: string | null;
  hasScene: boolean;
  hasPreview: boolean;
}

export function listThemes(): Promise<ThemeInfo[]> {
  return invoke("list_themes");
}

export function pickAndInstallTheme(): Promise<ThemeInfo | null> {
  return invoke("pick_and_install_theme");
}

export function removeTheme(id: string): Promise<boolean> {
  return invoke("remove_theme", { id });
}

export function getThemeScene(id: string): Promise<string | null> {
  return invoke("get_theme_scene", { id });
}

export function getThemePreview(id: string): Promise<string | null> {
  return invoke("get_theme_preview", { id });
}

export function openDownload(path: string): Promise<void> {
  return invoke("open_download", { path });
}
