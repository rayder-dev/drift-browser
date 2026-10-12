import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { OVERLAY_GAP_PX } from "./overlayGap";

export interface TabInfo {
  id: string;
  url: string;
  title: string;
  incognito: boolean;
  /** Frontend-only React key, set when a tab replaced the placeholder shown
   * while it was being created (see useTabs' `openNewTab`), so the strip
   * keeps animating the same element instead of fading one out and another
   * in. Absent otherwise — key by `renderKey ?? id`. */
  renderKey?: string;
}

// Sentinel URL for the New Tab Page. Must match NEW_TAB_URL in
// src-tauri/src/commands/tabs.rs.
export const NEW_TAB_URL = "browser://newtab";

// Sentinel URL for the History page. Must match HISTORY_URL in
// src-tauri/src/commands/tabs.rs.
export const HISTORY_URL = "browser://history";

// Sentinel URL for the Bookmarks page. Must match BOOKMARKS_URL in
// src-tauri/src/commands/tabs.rs.
export const BOOKMARKS_URL = "browser://bookmarks";

// Sentinel URL for the Downloads page. Must match DOWNLOADS_URL in
// src-tauri/src/commands/tabs.rs.
export const DOWNLOADS_URL = "browser://downloads";

// Sentinel URL for the Plugins manager page. Must match PLUGINS_URL in
// src-tauri/src/commands/tabs.rs.
export const PLUGINS_URL = "browser://plugins";

// Sentinel URL for the tracker-blocking dashboard. Must match
// ADBLOCK_STATS_URL in src-tauri/src/commands/tabs.rs.
export const ADBLOCK_STATS_URL = "browser://adblock-stats";

// Sentinel URL for the screenshot editor page. Must match SCREENSHOT_URL in
// src-tauri/src/commands/tabs.rs.
export const SCREENSHOT_URL = "browser://screenshot";

// Sentinel URL for the Site Permissions overview page. Must match
// PERMISSIONS_URL in src-tauri/src/commands/tabs.rs.
export const PERMISSIONS_URL = "browser://permissions";

// Sentinel URL for the Saved Articles page. Must match SAVED_ARTICLES_URL in
// src-tauri/src/commands/tabs.rs.
export const SAVED_ARTICLES_URL = "browser://saved-articles";

// The address the built-in stashed-tabs page used to have. It is the
// "tab-stashes" plugin now and the backend sends this address there
// (`resolve_internal_page` in src-tauri/src/commands/tabs.rs); it stays a
// known address so typing it is not mistaken for a search.
export const LEGACY_STASHES_URL = "browser://stashes";

/**
 * True for one of the browser's own pages — New Tab, History, Settings, a
 * plugin's page.
 *
 * These are not web content, and the distinction matters wherever tabs are
 * swept somewhere (a plugin that puts the open tabs away, a session save):
 * recording `browser://settings` stores a row that restores a page you can
 * already reach from a menu, and closing the page you are looking at can take
 * the window down with it.
 */
export function isInternalPageUrl(url: string): boolean {
  return url.startsWith("browser://");
}

// Sentinel URL for the Settings page. Must match SETTINGS_URL in
// src-tauri/src/commands/tabs.rs.
export const SETTINGS_URL = "browser://settings";

// Sentinel URL for the page listing bookmarks kept off the bookmarks bar.
// Must match HIDDEN_URL in src-tauri/src/commands/tabs.rs.
export const HIDDEN_URL = "browser://hidden";

/** `background` creates the tab without switching the content area to it —
 * the strip gains a row and the page on screen stays put. See `create_tab`
 * in src-tauri/src/commands/tabs.rs. */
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

/** Adds a tab to the strip without a live webview — already suspended, so
 * switching to it later resumes it the same way an idle-suspended tab
 * resumes. Used by session restore to avoid spinning up a renderer for
 * every saved tab on launch. See src-tauri/src/commands/tabs.rs's
 * `create_suspended_tab`. */
export function createSuspendedTab(url: string, title: string, incognito: boolean): Promise<TabInfo> {
  return invoke("create_suspended_tab", { url, title, incognito });
}

export function switchTab(id: string): Promise<void> {
  return invoke("switch_tab", { id });
}

/** `next` is the tab to show if `id` was in front (see `close_tab`). */
/** Mirrors commands::tabs::CloseTabResult. */
export interface CloseTabResult {
  /** The tab now in front, when the closed one was. */
  next: TabInfo | null;
  /** Tabs left in the window, counted by Rust as it removed this one. */
  remaining: number;
  /** Rust is closing the window, the closed tab having been its last. */
  closingWindow: boolean;
}

/** Moves a tab out of its window into a new browser window placed at
 * (`x`, `y`) on screen, in physical pixels — see
 * src-tauri/src/browser_window.rs. */
export function detachTab(id: string, x: number, y: number): Promise<void> {
  return invoke("detach_tab", { id, x, y });
}

/** The tabs of the window this chrome is in, and the one in front. */
export interface WindowTabs {
  tabs: TabInfo[];
  active: string | null;
  /** For a window opened from a link: the page its first tab opens. */
  startUrl?: string | null;
}

export function listWindowTabs(): Promise<WindowTabs> {
  return invoke("list_window_tabs");
}

export function closeTab(id: string, next?: string): Promise<CloseTabResult> {
  return invoke("close_tab", { id, next: next ?? null });
}

// Tears down a suspended tab's memory-idle content webview — see
// src-tauri/src/commands/tabs.rs's suspend_tab_impl. `switch_tab` already
// resumes a suspended tab automatically, so this is only needed for a
// manual "suspend now" action (e.g. a context-menu item).
export function suspendTab(id: string): Promise<void> {
  return invoke("suspend_tab", { id });
}

// Rebuilds a suspended tab's webview without switching to it.
export function resumeTab(id: string): Promise<void> {
  return invoke("resume_tab", { id });
}

/** A tab currently held below full speed by the CPU/RAM budgets — see
 * src-tauri/src/throttle. Level 1 clamps its timers to Chrome's own
 * background rate, level 2 considerably further. */
export interface TabThrottle {
  id: string;
  level: number;
}

// Only tabs above level 0 are listed; the ordinary answer is an empty array.
// Kept in step afterwards by the "tab-throttle-changed" event.
export function getThrottledTabs(): Promise<TabThrottle[]> {
  return invoke("get_throttled_tabs");
}

// Hands one tab its timers back now. Not sticky — the next sweep may
// throttle it again if it is still over budget; a "never" rule is how you
// say so permanently.
export function releaseTabThrottle(id: string): Promise<void> {
  return invoke("release_tab_throttle", { id });
}

// Mirrors the frontend's pinned-tab state into Rust so the idle-suspend
// sweep can exclude pinned tabs — see TabSystemContext's togglePinned.
export function setTabPinned(id: string, pinned: boolean): Promise<void> {
  return invoke("set_tab_pinned", { id, pinned });
}

// Per-tab "never suspend this tab" opt-out, independent of the global
// suspendInactiveTabs setting.
export function setTabSuspensionDisabled(id: string, disabled: boolean): Promise<void> {
  return invoke("set_tab_suspension_disabled", { id, disabled });
}

// Mutes/unmutes a tab's audio output at the WebView2 level — see
// TabSystemContext's toggleMuted.
export function setTabMuted(id: string, muted: boolean): Promise<void> {
  return invoke("set_tab_muted", { id, muted });
}

/** `httpFallback`: the `https://` was guessed for a scheme-less address,
 * so the tab may retry over `http://` if the site has no HTTPS. */
export function navigateTo(id: string, url: string, httpFallback?: boolean): Promise<void> {
  return invoke("navigate_to", { id, url, httpFallback: httpFallback ?? null });
}

/** The New Tab page's way to say the same about the navigation it is about
 * to start itself (see `navigateTo`). */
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

/** Reloads past the cache (Ctrl+F5). */
export function hardReload(id: string): Promise<void> {
  return invoke("hard_reload", { id });
}

/** The engine's "Save as" dialog for the page (Ctrl+S). */
export function savePageAs(id: string): Promise<void> {
  return invoke("save_page_as", { id });
}

/** A new browser window next to this one (Ctrl+N), or a private one
 * (Ctrl+Shift+N). */
/** A tab's back/forward list, from the engine (CDP
 * `Page.getNavigationHistory`). */
export interface NavigationHistory {
  currentIndex: number;
  entries: { id: number; url: string; title: string }[];
}

export function getNavigationHistory(id: string): Promise<NavigationHistory> {
  return invoke("cdp_send", { id, method: "Page.getNavigationHistory", params: null });
}

/** Steps a tab straight to one entry of its back/forward list. */
export function goToHistoryEntry(id: string, entryId: number): Promise<void> {
  return invoke("cdp_send", { id, method: "Page.navigateToHistoryEntry", params: { entryId } });
}

/** The text on the system clipboard, null when it holds none. */
export function readClipboardText(): Promise<string | null> {
  return invoke("read_clipboard_text");
}

export function openNewWindow(incognito: boolean, url?: string): Promise<void> {
  return invoke("open_new_window", { incognito, url: url ?? null });
}

/** Answers a page's own dialog (`page-dialog`, see page_dialogs.rs). */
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

// Docks/undocks the Insight panel — reserves its size on the edge it is
// docked to, same shape as open/closeReadingMode. Chrome-side layout only:
// what the panel inspects goes through the DevTools Protocol bridge.
export function setInsightPanelOpen(
  open: boolean,
  side?: "left" | "right" | "bottom",
  size?: number,
): Promise<void> {
  return invoke("set_insight_panel_open", { open, side: side ?? null, size: size ?? null });
}

/** The engine's own, full DevTools for the tab, in a window of its own. */
export function insightOpenDevtools(id: string): Promise<void> {
  return invoke("insight_open_devtools", { id });
}

/** Starts dragging the docked panel's edge; Rust follows the pointer until
 * the button is released (see `insight_start_resize`). */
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
  /** Working set of the renderer process backing this tab, in bytes. */
  bytes: number;
  /** True when other tabs share that renderer, so the figure covers all of
   * them rather than this tab alone. */
  shared: boolean;
  /** 0-100, normalized across all logical processors. `null` on this
   * renderer's first-ever sample — CPU% is a rate, so it takes two readings
   * to exist at all (see src-tauri/src/memory.rs's `cpu_percent`). */
  cpuPercent: number | null;
}

/** Per-tab memory for the preview card's "Memory" row. Only tabs with a
 * live webview are reported — a suspended tab has no renderer to measure.
 * See src-tauri/src/memory.rs. */
export function getTabMemory(): Promise<TabMemory[]> {
  return invoke("get_tab_memory");
}

/** `tabId` lets the backend see whether the address bar belongs to an
 * incognito tab, which suppresses the remote search-suggest lookup (local
 * history/bookmark matches are returned either way). Derived from
 * BrowserState there rather than asserted here. */
export function getSuggestions(query: string, tabId?: string | null): Promise<SuggestionsResult> {
  return invoke("get_suggestions", { query, tabId: tabId ?? null });
}

export function listRecentlyClosed(): Promise<TabInfo[]> {
  return invoke("list_recently_closed");
}

export function reopenClosedTab(): Promise<TabInfo | null> {
  return invoke("reopen_closed_tab");
}

export type PermissionKind = "camera" | "microphone" | "geolocation" | "notifications" | "cookies" | "autoplay";
export type PermissionValue = "allow" | "deny" | "ask";

export function getPermission(origin: string, kind: PermissionKind): Promise<PermissionValue> {
  return invoke("get_permission", { origin, kind });
}

export function setPermission(origin: string, kind: PermissionKind, value: PermissionValue): Promise<void> {
  return invoke("set_permission", { origin, kind, value });
}

export function listPermissions(origin: string): Promise<Partial<Record<PermissionKind, PermissionValue>>> {
  return invoke("list_permissions", { origin });
}

// Every origin with at least one saved decision — backs the Site
// Permissions overview page. Each entry is `[origin, kinds]`, mirroring the
// Rust side's `Vec<(String, HashMap<...>)>` tuple serialization.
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

// Deletes every stored cookie for `origin` — WebView2 only exposes a
// per-origin API for cookies, not cache/local storage (those only clear
// browser-wide), so that's all this actually does.
/** One site's cookies, aggregated — mirrors commands::site_data::SiteData.
 * Cookies are the only site data WebView2 lets the browser enumerate; see
 * that module for what cannot be seen and why. */
export interface SiteData {
  host: string;
  cookies: number;
  /** What the cookies occupy as text (name + value + domain + path). */
  bytes: number;
  /** How many of them outlive the session. */
  persistent: number;
}

export interface SiteCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  /** Seconds since the epoch, or null for a session cookie. */
  expires: number | null;
  secure: boolean;
  httpOnly: boolean;
}

export function listSiteData(): Promise<SiteData[]> {
  return invoke("list_site_data");
}

export function listSiteCookies(host: string): Promise<SiteCookie[]> {
  return invoke("list_site_cookies", { host });
}

/** Asks a tab that has `host` open for its `navigator.storage.estimate()`.
 * The answer arrives as a "site-storage-estimate" event ({ host, usage }),
 * and never arrives at all when no tab has the site open — there is no
 * host-side API for this figure. */
export function requestSiteStorageEstimate(host: string): Promise<void> {
  return invoke("request_site_storage_estimate", { host });
}

/** Opens a page in a window of its own — no tabs, no address bar. See
 * src-tauri/src/site_app.rs. */
export function openSiteAsApp(url: string, title?: string): Promise<void> {
  return invoke("open_site_as_app", { url, title });
}

/** Writes a desktop shortcut that opens the page as an app, and resolves to
 * the path of the shortcut it wrote. The site's own favicon becomes the
 * shortcut's icon when it can be fetched — see src-tauri/src/site_app.rs. */
export function createSiteAppShortcut(url: string, title?: string): Promise<string> {
  return invoke("create_site_app_shortcut", { url, title });
}

/** Asks a tab that has `host` open to empty its localStorage,
 * sessionStorage, IndexedDB databases and Cache Storage. Rejects when no tab
 * has the site open — that data is only reachable from inside the origin.
 * Cookies are separate: see `clearSiteData`. */
export function requestSiteStorageClear(host: string): Promise<void> {
  return invoke("request_site_storage_clear", { host });
}

/** Deletes every cookie filed under `host` and resolves to how many went.
 * Precise where `clearSiteData` is approximate — see
 * commands::site_data::clear_site_cookies for why the URI-based call could
 * not do this. */
/** Removes exactly one cookie, identified by name + domain + path — the
 * store's own identity for one. Answers false if it was already gone. */
export function deleteSiteCookie(host: string, name: string, path: string): Promise<boolean> {
  return invoke("delete_site_cookie", { host, name, path });
}

/** Creates a cookie, or replaces the one with the same name, domain and
 * path. `expires` is seconds since the epoch; null writes a session cookie.
 * See src-tauri/src/commands/site_data.rs. */
export function saveSiteCookie(cookie: {
  /** Verbatim, leading dot included: `.example.com` (all subdomains) and
   * `example.com` (that host only) are two different cookies. */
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

/** `withParents`: also the parent domains' cookies the page at `host` is
 * sent — what "clear cookies for this site" from the address bar means. The
 * site-data list leaves it off and deletes exactly the row it counted. */
export function clearSiteCookies(host: string, withParents = false): Promise<number> {
  return invoke("clear_site_cookies", { host, withParents });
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

// Persists the switch, then restarts the whole app — every profile-scoped
// piece of state (history/bookmarks/downloads/permissions/settings, and
// WebView2's own cookie/cache storage) is resolved fresh from the new
// profile's own directory at startup (see src-tauri/src/lib.rs's setup()),
// so this call never actually resolves in the switching window.
/** Tells Rust the session has been saved in answer to `flush-session`. */
export function sessionFlushed(): Promise<void> {
  return invoke("session_flushed");
}

export function switchProfile(id: string): Promise<void> {
  return invoke("switch_profile", { id });
}

// Mirrors PluginManifest in src-tauri/src/plugins/manifest.rs (serde camelCase).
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
  /** The title in other interface languages, by language code. */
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
  /** `name` in other interface languages. */
  names?: Record<string, string>;
  version: string;
  description: string;
  /** `description` in other interface languages. */
  descriptions?: Record<string, string>;
  author: string;
  minBrowserVersion: string | null;
  permissions: PluginPermission[];
  background: { script: string } | null;
  contentScripts: { matches: string[]; js: string[]; runAt: "document_start" | "document_end" }[];
  icon: string | null;
  ui?: PluginUiEntry | null;
}

// Mirrors InstalledPlugin in src-tauri/src/plugins/storage.rs.
export interface InstalledPlugin {
  manifest: PluginManifest;
  enabled: boolean;
  grantedPermissions: PluginPermission[];
}

export function listPlugins(): Promise<InstalledPlugin[]> {
  return invoke("list_plugins");
}

// Mirrors AvailablePlugin in src-tauri/src/plugins/catalog.rs.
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

// Mirrors PluginUi in src-tauri/src/plugins/ui.rs: what an enabled plugin adds
// to the browser's own interface.
export interface PluginButtonView {
  /** What a click runs: `@toolbar` for the main button, else a command id. */
  command: string;
  /** `tabsStart` sits ahead of the first tab; the rest are in the toolbar. */
  placement: "toolbar" | "tabsStart";
  /** `popup` opens the plugin's page in a panel under the button; `view`
   * makes the button a tab of its own that shows the page in the window. */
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

/** A click on a plugin's toolbar button (`@toolbar`) or a pick from the
 * palette. Delivered only to that plugin's own background page. */
export function runPluginCommand(
  pluginId: string,
  commandId: string,
  text?: string,
): Promise<void> {
  return invoke("run_plugin_command", { pluginId, commandId, text: text ?? null });
}

/** The browser window answering a request the plugin host asked of it. */
export function pluginFrontendReply(requestId: string, response: unknown): Promise<void> {
  return invoke("plugin_frontend_reply", { requestId, response });
}

/** Where a plugin's own file is served from (see src-tauri/src/plugins/page.rs). */
export function pluginFileUrl(pluginId: string, file: string): string {
  return `http://drift-plugin.localhost/${pluginId}/${file}`;
}

export interface PluginPageInfo {
  id: string;
  name: string;
  page: string;
}

// The next three are called only by plugin-page.html, the shell around a
// plugin's page. The plugin is named by that tab's own address on the Rust
// side; none of them takes an id.
export function pluginPageInfo(): Promise<PluginPageInfo> {
  return invoke("plugin_page_info");
}

export function pluginPageStorageGet(key: string): Promise<unknown> {
  return invoke("plugin_page_storage_get", { key });
}

export function pluginPageSend(message: unknown): Promise<unknown> {
  return invoke("plugin_page_send", { message });
}

/** The window shows this plugin's page in a panel: until it is closed, the
 * three calls above answer for that plugin in this window. */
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

/** Requests blocked on the page the given tab is currently showing. */
export function getTabBlockedCount(id: string): Promise<number> {
  return invoke("get_tab_blocked_count", { id });
}

// Mirrors TrackerCount/SiteBlockedStats in src-tauri/src/adblock/engine.rs.
export interface TrackerCount {
  host: string;
  count: number;
}

/** The hosts blocked on the page tab `id` is showing, most blocked first. */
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

// Captures tab `id`'s current viewport as a PNG data URL and stashes it for
// the screenshot editor tab (browser://screenshot) to pick up via
// takePendingScreenshot(). See src-tauri/src/commands/screenshot.rs.
export function captureScreenshot(id: string): Promise<string> {
  return invoke("capture_screenshot", { id });
}

// Returns and clears the most recently captured screenshot — called once by
// the editor tab on mount.
export function takePendingScreenshot(): Promise<string | null> {
  return invoke("take_pending_screenshot");
}

// Prompts for a save location and writes `dataUrl` (a PNG data URL) to disk.
// Resolves to whether the user actually saved (false if they cancelled).
export function saveScreenshot(dataUrl: string): Promise<boolean> {
  return invoke("save_screenshot", { dataUrl });
}

export interface CaptureTile {
  dataUrl: string;
  /** CSS-pixel scroll offset this tile was captured at. */
  y: number;
}

export interface FullPageCapture {
  tiles: CaptureTile[];
  pageWidth: number;
  pageHeight: number;
  viewportHeight: number;
  devicePixelRatio: number;
}

// Captures tab `id`'s entire scrollable page as viewport-sized tiles —
// stitch with lib/screenshotStitch.ts's stitchFullPageCapture, then hand the
// result to stashScreenshot before opening the editor tab. See
// src-tauri/src/screenshot.rs's capture_full_page for why stitching happens
// here instead of in Rust.
export function captureFullPageScreenshot(id: string): Promise<FullPageCapture> {
  return invoke("capture_full_page_screenshot", { id });
}

// Stashes an already-assembled data URL for the editor tab to pick up — the
// full-page flow's counterpart to captureScreenshot's built-in stash.
export function stashScreenshot(dataUrl: string): Promise<void> {
  return invoke("stash_screenshot", { dataUrl });
}

export type TabLayout = "horizontal" | "vertical";

/** What the budgets do with one site's background tabs.
 *
 * "auto" throttles it once it is over budget, "never" leaves it alone
 * whatever it costs, and "always" throttles it the moment it goes to the
 * background — the setting for a site you already know spins for nothing. */
export type BudgetPolicy = "auto" | "never" | "always";

// Mirrors BudgetRule in src-tauri/src/throttle/policy.rs.
export interface TabBudgetRule {
  /** Matches this host and every subdomain of it. */
  host: string;
  policy: BudgetPolicy;
  /** Per-site replacements for the global budgets. Null uses the global
   * figure, which is not the same as a large number. */
  cpuPercent: number | null;
  memoryMb: number | null;
  /** Whether this site may be throttled while it is actually making sound.
   * Off everywhere by default: a tab playing music in the background is
   * doing what it was left open to do. */
  throttleWithAudio: boolean;
}

// Mirrors Settings in src-tauri/src/settings/storage.rs (serde camelCase).
export interface Settings {
  tabLayout: TabLayout;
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
  /** On by default, independent of suspendInactiveTabs. Suspends the
   * least-recently-used background tabs whenever tab renderer processes
   * together use more than half the machine's physical RAM, regardless of
   * the idle timeout above — see src-tauri/src/commands/suspension.rs's
   * run_memory_pressure_sweep. */
  suspendUnderMemoryPressure: boolean;
  /** Master switch for the per-tab CPU/RAM budgets — see
   * src-tauri/src/throttle. On by default. */
  tabBudgetEnabled: boolean;
  /** A background tab's share of the whole machine's CPU (all cores) before
   * its timers start being slowed down. */
  tabCpuBudgetPercent: number;
  /** A background tab's working set, in MB, before the same. Ignored while
   * the tab shares a renderer with others, where the figure is the group's. */
  tabMemoryBudgetMb: number;
  /** Per-site exceptions to the two figures above; the rule naming the most
   * of a host wins. */
  tabBudgetRules: TabBudgetRule[];
  restoreLastSessionOnLaunch: boolean;
  /** Whether address-bar typing may be sent to the remote suggest endpoint.
   * The only thing in the browser that leaves the machine as you type;
   * local history/bookmark suggestions are unaffected. */
  searchSuggestionsEnabled: boolean;
  /** On by default. Whether the startup "you usually open these" prompt
   * (see lib/habitMemory.ts) is allowed to appear — entirely a client-side
   * history aggregation, nothing new sent or stored. */
  habitSuggestionsEnabled: boolean;
  /** Forces a dark appearance (CSS filter invert) on web pages that don't
   * already have their own dark theme — see src-tauri/src/dark_mode.rs. */
  forceDarkWebContent: boolean;
  /** User-remapped keyboard shortcuts — action id (see
   * src/lib/shortcuts.ts's SHORTCUT_DEFS) to combo string. Only contains
   * entries that differ from the default. */
  customShortcuts: Record<string, string>;
  /** Toolbar Home button destination. "browser://newtab" by default. */
  homepage: string;
  /** "google" | "duckduckgo" | "bing" | "yandex" | "custom" — see lib/searchEngine.ts. */
  searchEngine: string;
  /** URL template for "custom", must contain %s. */
  customSearchUrl: string;
  /** Off by default. Warns before loading a known phishing/malware site —
   * see src-tauri/src/security/mod.rs. */
  phishingProtectionEnabled: boolean;
  /** On by default. Strips the Cookie header from cross-site subresource
   * requests — see src-tauri/src/adblock/webview_filter.rs. */
  blockThirdPartyCookies: boolean;
  /** On by default. Truncates Referer to origin-only on cross-site
   * subresource requests. */
  referrerProtectionEnabled: boolean;
  /** Top-level hostnames exempted from referrer truncation. */
  referrerProtectionAllowlist: string[];
  /** Off by default (can break plain-HTTP-only sites). Redirects every
   * http:// request to https://. */
  httpsOnlyMode: boolean;
  /** Hostnames allowed to load over plain HTTP even when httpsOnlyMode is on. */
  httpsOnlyAllowlist: string[];
  /** Off by default (breaks direct peer-to-peer on the local network).
   * Strips `typ host` ICE candidates — the machine's own LAN addresses —
   * from everything a page can read out of WebRTC. Calls still connect via
   * STUN/TURN; see src-tauri/src/webrtc.rs. */
  webrtcIpProtection: boolean;
  /** Off by default. Merges bookmarks, bookmark folders and history with
   * every other device publishing into syncFolder — see src-tauri/src/sync. */
  syncEnabled: boolean;
  /** The directory synced through; usually one a cloud client already
   * replicates. Empty means unset, and sync does nothing. */
  syncFolder: string;
  /** Optional. Set, every device file is encrypted and every device must be
   * given the same one. Empty writes plain JSON. */
  syncPassphrase: string;
  /** How often a sync runs while the app is open. */
  syncIntervalMinutes: number;
  /** Off by default. Adds the cookie/consent-notice filter lists and undoes
   * the scroll locks removed dialogs leave behind. Consents to nothing —
   * see src-tauri/src/adblock/cookie_banners.rs. */
  blockCookieBanners: boolean;
  /** Off by default. Perturbs canvas pixels, audio samples, the reported GPU
   * and the core count so a site cannot recognise this machine by its
   * hardware — see src-tauri/src/fingerprint.rs. */
  fingerprintProtection: boolean;
  /** On by default. `Sec-GPC: 1` and `navigator.globalPrivacyControl`: asks
   * every site not to sell or share what it learns — see
   * src-tauri/src/privacy.rs. */
  sendGpc: boolean;
  /** Off by default. The older `DNT: 1` header and `navigator.doNotTrack`. */
  sendDnt: boolean;
  /** On by default. Removes `utm_*`, `fbclid`, `gclid` and the like from an
   * address before the page opens. */
  stripTrackingParams: boolean;
  /** How hard the engine's tracking prevention works. */
  trackingPrevention: TrackingPrevention;
  /** Off by default. Rounds the position a page is given to about a city. */
  approximateLocation: boolean;
  /** On by default. Warns before a password goes into a plain http page. */
  warnInsecureForms: boolean;
  /** On by default. Warns before opening an address that imitates another
   * with letters from a different alphabet. */
  warnLookalikeDomains: boolean;
  /** On by default. Marks risky files in the downloads list. */
  warnRiskyDownloads: boolean;
  /** History older than this many days is deleted; 0 keeps it. */
  historyRetentionDays: number;
  /** A user-agent string to send to particular sites, keyed by hostname
   * (matching that host and its subdomains). Applied as a header rewrite —
   * see src-tauri/src/adblock/webview_filter.rs. */
  siteUserAgents: Record<string, string>;
  /** Smallest text size, in px, any page may render. 0 leaves pages alone.
   * Fixed by the engine at startup, so it takes effect on the next launch —
   * see src-tauri/src/state/browser_state.rs. */
  minimumFontSize: number;
  /** When on, forceDarkWebContent is driven by the resolved theme rather
   * than by hand — the same time-of-day resolution the interface already
   * uses. See src-tauri/src/settings/storage.rs. */
  forceDarkFollowsTheme: boolean;
  /** Off by default. Keeps the opening few thousand characters of each
   * page's visible text so history can be searched by content. Never for
   * incognito tabs — see src-tauri/src/page_index. */
  indexPageText: boolean;
  /** Off by default. Clears cookies/history (and cache, globally) for the
   * previous session on next launch — see security::cleanup. */
  clearDataOnExit: boolean;
  /** Hostnames exempted from the clearDataOnExit sweep. */
  clearDataWhitelist: string[];
  /** Top-level hostnames where ad/tracker blocking is skipped entirely —
   * see src-tauri/src/adblock/webview_filter.rs. */
  translationTargetLang: string;
  /** Interface language: "auto" (follow the system), "en" or "ru". See src/i18n. */
  uiLanguage: string;
  translationAutoLanguages: string[];
  /** Hosts never translated automatically. */
  translationNeverSites: string[];
  adblockEnabled: boolean;
  adblockAllowlist: string[];
  /** Off by default (can visibly break pages). Data-saver mode: sends
   * "Save-Data: on" on every request and blocks all image requests outright
   * — no size threshold (WebView2 can't cheaply tell a heavy image from a
   * light one before fetching it — see Settings::turbo_mode in Rust for
   * why). */
  turboMode: boolean;

  /** Where downloads are saved. Empty means the OS Downloads folder, which
   * is also the fallback if this folder no longer exists. */
  downloadDir: string;
  /** Ask for a location for every download instead of saving straight to
   * downloadDir. */
  askWhereToSave: boolean;
  /** Open a finished download in its default application. */
  openDownloadWhenDone: boolean;

  /** What the tab opened at launch shows. "restore-session" also turns on
   * the "reopen last session?" prompt — Rust keeps
   * restoreLastSessionOnLaunch in step with this. */
  startupMode: StartupMode;
  /** Opened at launch, one tab each, when startupMode is "pages". */
  startupPages: string[];

  /** Insert a new tab after the current one instead of at the end. */
  openNewTabNextToCurrent: boolean;
  /** Switch to a tab opened from a link instead of leaving it behind. */
  focusTabOpenedFromLink: boolean;
  focusNewBlankTab: boolean;
  blockAutoplay: boolean;
  /** Ctrl+Tab walks most-recently-used order rather than the strip. */
  ctrlTabRecentOrder: boolean;

  /** Zoom applied to a page with no remembered per-site level. */
  defaultZoom: number;
  /** Remember zoom per site and reapply it on the next visit. */
  rememberZoomPerSite: boolean;
  /** Remembered zoom levels, keyed by origin ("https://example.com"). */
  siteZoom: Record<string, number>;

  /** User-defined search engines, usable by keyword. */
  customEngines: CustomEngine[];

  /** Show the bookmarks bar. Changes how tall the browser chrome is — see
   * lib/chromeMetrics.ts. */
  showBookmarksBar: boolean;
  /** Tighter chrome (shorter toolbar and tab strip). Also changes the chrome
   * height. */
  compactUi: boolean;
  /** The window shrinks into its taskbar button when minimised and grows out
   * of it when brought back. */
  genieEffect: boolean;

  /** Reopen the window where and how big it was last closed. */
  restoreWindowGeometry: boolean;
  /** Last window position/size — written on close, read on launch. */
  windowGeometry: WindowGeometry | null;
  /** Confirm before closing a window that holds more than one tab. */
  warnClosingMultipleTabs: boolean;
  /** Restore the previous session outright instead of offering it. Only
   * meaningful while startupMode is "restore-session". */
  restoreSessionWithoutAsking: boolean;

  /** Show the whole URL instead of emphasising the domain. */
  showFullUrl: boolean;
  /** Select the entire address on click. */
  selectUrlOnClick: boolean;
  /** Engine for incognito tabs; empty means the same as everywhere else. */
  incognitoSearchEngine: string;

  showHomeButton: boolean;
  showDownloadsButton: boolean;
  /** When a tab shows its close button. */
  tabCloseButton: TabCloseButton;
  /** The outline of a tab in the horizontal strip. */
  tabShape: TabShape;
  /** Narrowest a tab may be squeezed, in pixels. */
  minTabWidth: number;
  middleClickClosesTab: boolean;
  /** Closing the last tab closes the window rather than leaving it empty. */
  closeWindowOnLastTab: boolean;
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

/** A user-defined search engine — see Settings::customEngines. */
export interface CustomEngine {
  /** First word typed in the address bar to route the rest to this engine. */
  keyword: string;
  label: string;
  /** %s is replaced with the URL-encoded query. */
  urlTemplate: string;
}

export type SettingsPatch = Partial<Settings>;

export type TrackingPrevention = "off" | "basic" | "balanced" | "strict";

/** The page this launch was asked to open — a link clicked in another
 * application while this browser is the system default, or a file opened
 * with it. Null for an ordinary launch, and consumed by the first caller so
 * a chrome reload doesn't reopen it. */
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

/** A tab that has played sound in its current document — what the media
 * panel lists. Mirrors commands::media::AudibleTab. */
export interface AudibleTab {
  id: string;
  title: string;
  url: string;
  /** Making sound right now, as opposed to paused but still listed. */
  playing: boolean;
  /** Silenced at the WebView2 level — see `setTabMuted`. */
  muted: boolean;
}

export function listAudibleTabs(): Promise<AudibleTab[]> {
  return invoke("list_audible_tabs");
}

/** Pauses or resumes a tab's media from outside the page. Resuming starts
 * exactly what this paused — see commands::media::set_tab_playing. */
export function setTabPlaying(id: string, playing: boolean): Promise<void> {
  return invoke("set_tab_playing", { id, playing });
}

// Asks the tab's active/best <video> to enter native Picture-in-Picture —
// fire-and-forget, see src-tauri/src/commands/media.rs.
export function requestPictureInPicture(id: string): Promise<void> {
  return invoke("request_picture_in_picture", { id });
}

// Navigates the current tab's webview to the New Tab page in-place (without
// opening an additional tab). Used by the Home button when homepage = browser://newtab.
export function resetTabToNewtab(id: string): Promise<void> {
  return invoke("reset_tab_to_newtab", { id });
}

// Relays "site-force-dark-toggle" to the specified tab's content webview via
// the Rust backend (direct JS emitTo doesn't reliably reach child webviews).
export function toggleSiteForceDark(id: string): Promise<void> {
  return invoke("toggle_site_force_dark", { id });
}

// Asks the specified tab's dark_mode script to report its current per-site state.
export function requestSiteForceDarkState(id: string): Promise<void> {
  return invoke("request_site_force_dark_state", { id });
}

// Native tab-content webviews composite on top of the chrome webview within
// their rectangle, so full-window chrome overlays (like ShortcutsPanel) are
// invisible wherever they'd overlap it unless it's hidden first.
export function setWebviewVisible(id: string, visible: boolean): Promise<void> {
  return invoke("set_webview_visible", { id, visible });
}

export interface ContentOverlayRect {
  extraTop: number;
  /** Viewport y the notch starts at. 0 cuts from the webview's top edge (the
   * horizontal layout's previews hang from it); the vertical sidebar's
   * previews sit part-way down the page and must not blank what is above. */
  top: number;
  left: number;
  right: number;
  /** Corner radius of the hole, in CSS px. 0 is a plain rectangle. */
  radius: number;
}

// Tauri commands run on a thread-pool with no ordering guarantee, so two
// calls fired close together (e.g. a tab preview opening while the theme
// dropdown is already open) can be applied out of order on the Rust side.
// Stamping every call with a monotonically increasing counter lets Rust drop
// any call that's older than the newest one it's already applied, instead of
// a stale, smaller rect silently overwriting the current, larger one.
let contentOverlaySeq = 0;

// Clips a notch matching `rect` out of the tab's content webview instead of
// moving or hiding it outright, so a toolbar dropdown that needs some of the
// content area's top strip can paint through without shifting the page or
// blanking out playing video/live content underneath it. Pass extraTop: 0 to
// remove the clip and restore the tab to painting its full rectangle.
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

// Positions, sizes, and reveals the dedicated always-on-top "overlay"
// webview (see src-tauri/src/commands/tabs.rs) to show `kind`'s content —
// used by toolbar dropdowns (theme switcher, overflow menu) that render into
// a genuinely separate native window instead of the tab-preview's
// content-webview-clipping trick, since they don't need to render *through*
// any tab's page.
export function showOverlay(kind: string, rect: OverlayRect, payload?: unknown): Promise<void> {
  // Kept inside the window: the vertical layout's buttons sit at the bottom of
  // the sidebar, where a panel opened "below" its button would fall off the
  // screen. It slides up to fit instead.
  const top =
    rect.top + rect.height > window.innerHeight
      ? Math.max(window.innerHeight - rect.height - OVERLAY_GAP_PX, OVERLAY_GAP_PX)
      : rect.top;
  // Anything opened from inside the vertical sidebar appears beside it, in the
  // page area, so it never covers the buttons it came from.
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

/** Progress of a page translation, emitted as "translation-progress". */
export interface TranslationProgress {
  tabId: string;
  /** "downloading" | "translating" | "done" | "error" */
  stage: string;
  /** 0..100 while a model is downloading. */
  percent?: number;
  message?: string;
}

/** What one click on the translate button would do. */
export interface TranslationPlan {
  /** Detected page language, or null when it could not be told. */
  source: string | null;
  /** Language the user reads in. */
  target: string;
  /** Page is already in the target language. */
  sameLanguage: boolean;
  /** A model exists for this direction. */
  supported: boolean;
  /** That model is already on disk. */
  downloaded: boolean;
}

/** Detects the page language and works out what translating it would mean. */
export function planTranslation(id: string): Promise<TranslationPlan> {
  return invoke("plan_translation", { id });
}

/** One translation direction, as the picker lists it. */
export interface TranslationModel {
  from: string;
  to: string;
  /** Already on disk; selecting it translates without any network access. */
  downloaded: boolean;
  /** Bytes a download would transfer, or bytes on disk once downloaded. */
  sizeBytes: number;
}

/** Every direction available, marked with whether it is already downloaded. */
export function listTranslationModels(): Promise<TranslationModel[]> {
  return invoke("list_translation_models");
}

/** Translates a short piece of text — the selection bubble uses this too. */
export function translateText(text: string, target?: string): Promise<string> {
  return invoke("translate_text", { text, target: target ?? null });
}

/** Cache hits, misses and entry count. */
export function translationCacheStats(): Promise<[number, number, number]> {
  return invoke("translation_cache_stats");
}

export function clearTranslationCache(): Promise<void> {
  return invoke("clear_translation_cache");
}

/** Deletes a downloaded direction. Returns whether anything was removed. */
export function removeTranslationModel(source: string, target: string): Promise<boolean> {
  return invoke("remove_translation_model", { source, target });
}

/** Translates the page in `id`, returning how many blocks were replaced. */
export function translatePage(id: string, source: string, target: string): Promise<number> {
  return invoke("translate_page", { id, source, target });
}

/** Puts a translated page back to its original text. */
export function revertTranslation(id: string): Promise<void> {
  return invoke("revert_translation", { id });
}

/** The chrome's resolved theme colours, for the pages Rust draws inside a
 * tab (error, filter-block and warning pages — see src-tauri/src/page_theme.rs). */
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

/** Moves this tab to another of the browser's own pages (see
 * `navigate_internal` in src-tauri/src/commands/tabs.rs). */
export function navigateInternal(page: "hidden" | "bookmarks"): Promise<void> {
  return invoke("navigate_internal", { page });
}

/** Deletes every hidden bookmark and private folder, then drops the
 * password -- the hidden page's "Forgot the password?". */
export function resetHiddenBookmarks(): Promise<void> {
  return invoke("reset_hidden_bookmarks");
}

export function hideOverlay(): Promise<void> {
  return invoke("hide_overlay");
}

/**
 * Grows or shrinks the open overlay window, keeping its position.
 *
 * For panels whose height depends on what the user does inside them — the
 * overlay is a real OS window, so a panel cannot simply expand past the size
 * it was opened at.
 */
/** `growLeft` keeps the right edge in place, for menus right-aligned under
 * their trigger (see `resize_overlay`). */
export function resizeOverlay(width: number, height: number, growLeft = false, top?: number): Promise<void> {
  return invoke("resize_overlay", { width, height, growLeft, top: top ?? null });
}

export interface HistoryEntry {
  url: string;
  title: string;
  visitedAt: number;
}

/** Newest first; `offset` skips that many matches, for reading a page at a
 * time. */
export function getHistory(query?: string, limit?: number, offset?: number): Promise<HistoryEntry[]> {
  return invoke("get_history", { query: query ?? null, limit: limit ?? null, offset: offset ?? null });
}

export function clearHistory(): Promise<void> {
  return invoke("clear_history");
}

/** Forgets one page — every visit to it, not just the newest. Resolves to
 * whether anything matched. Used by the address bar's "remove suggestion". */
export function removeHistoryEntry(url: string): Promise<boolean> {
  return invoke("remove_history_entry", { url });
}

/** Forgets one visit — a single row of the history page, which lists a line
 * per visit. Resolves to whether that row was still there.
 *
 * Deliberately not the same as `removeHistoryEntry`: see
 * `HistoryState::remove_visit` for why deleting a suggestion and deleting a
 * row mean different things. */
export function removeHistoryVisit(url: string, visitedAt: number): Promise<boolean> {
  return invoke("remove_history_visit", { url, visitedAt });
}

// --- Encrypted profile backup (src-tauri/src/backup) --------------------

/** What a backup of this profile would hold. */
export interface BackupSummary {
  files: number;
  bytes: number;
}

/** What a backup says about itself, read before anything is overwritten. */
export interface BackupManifest {
  createdAt: number;
  appVersion: string;
  profileName: string;
  fileCount: number;
}

export interface BackupPreview {
  /** The file the user picked, carried back so the restore opens that exact
   * one rather than asking them to find it a second time. */
  path: string;
  manifest: BackupManifest;
}

export interface BackupRestored {
  manifest: BackupManifest;
  files: number;
  /** Directory inside the profile holding what was replaced. */
  rollback: string;
}

export function profileBackupSummary(): Promise<BackupSummary> {
  return invoke("profile_backup_summary");
}

/** Opens a save dialog and writes the backup. Resolves to the path, or null
 * if the dialog was dismissed. */
export function exportProfileBackup(password: string): Promise<string | null> {
  return invoke("export_profile_backup", { password });
}

/** Opens a file dialog and reads what is inside, without touching anything.
 * Null when the dialog was dismissed. */
export function inspectProfileBackup(password: string): Promise<BackupPreview | null> {
  return invoke("inspect_profile_backup", { password });
}

/** Replaces this profile's data with the backup's. The app restarts a moment
 * after this resolves — see the command's own comment for why it must. */
export function restoreProfileBackup(path: string, password: string): Promise<BackupRestored> {
  return invoke("restore_profile_backup", { path, password });
}

/** A picture the user gave the browser: the bytes to draw, and which part of
 * them to keep in view once it has been scaled to fill a frame of a
 * different shape.
 *
 * `x` and `y` are percentages meaning what CSS means by them — 0 is the left
 * or top edge, 100 the right or bottom, 50 the centre — because that is
 * where they go: `background-position` for the wallpaper, `object-position`
 * for an avatar. Both arrive together so a page never draws the picture
 * centred for a frame and then jumps. */
export interface StoredImage {
  url: string;
  x: number;
  y: number;
}

/** The New Tab wallpaper, or null when none is set. Stored per profile —
 * see src-tauri/src/images.rs. */
export function getNewTabWallpaper(): Promise<StoredImage | null> {
  return invoke("get_newtab_wallpaper");
}

/** Opens a file picker. Resolves to false if the dialog was dismissed. */
export function setNewTabWallpaper(): Promise<boolean> {
  return invoke("set_newtab_wallpaper");
}

/** Moves the wallpaper within the window — see `StoredImage`. */
export function setNewTabWallpaperPosition(x: number, y: number): Promise<void> {
  return invoke("set_newtab_wallpaper_position", { x, y });
}

/** Undoes the last `setNewTabWallpaper`: back to the picture it replaced, or
 * to none if that was the first one. Cancelling out of positioning a picture
 * that was just chosen means the picture too, not only the framing. */
export function restoreNewTabWallpaper(): Promise<void> {
  return invoke("restore_newtab_wallpaper");
}

export function clearNewTabWallpaper(): Promise<void> {
  return invoke("clear_newtab_wallpaper");
}

/** A profile's picture, or null while it still uses its coloured initial. */
export function getProfileAvatar(id: string): Promise<StoredImage | null> {
  return invoke("get_profile_avatar", { id });
}

/** Opens a file picker. Resolves to false if the dialog was dismissed. */
export function setProfileAvatar(id: string): Promise<boolean> {
  return invoke("set_profile_avatar", { id });
}

/** Moves the picture within its circle — see `StoredImage`. */
export function setProfileAvatarPosition(id: string, x: number, y: number): Promise<void> {
  return invoke("set_profile_avatar_position", { id, x, y });
}

/** Undoes the last `setProfileAvatar` — see `restoreNewTabWallpaper`. */
export function restoreProfileAvatar(id: string): Promise<void> {
  return invoke("restore_profile_avatar", { id });
}

export function clearProfileAvatar(id: string): Promise<void> {
  return invoke("clear_profile_avatar", { id });
}

// Both prompt for a file (save/open) natively on the Rust side — resolves to
// `null`/`0` if the user cancels the dialog rather than rejecting.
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

// New Tab page's actual shortcut grid source — `getTopSites` above merged
// with manually pinned/removed entries (see
// src-tauri/src/commands/newtab.rs::get_new_tab_shortcuts).
export function getNewTabShortcuts(limit: number): Promise<ShortcutSite[]> {
  return invoke("get_new_tab_shortcuts", { limit });
}

export function addNewTabShortcut(url: string, label: string): Promise<void> {
  return invoke("add_new_tab_shortcut", { url, label });
}

export function removeNewTabShortcut(url: string): Promise<void> {
  return invoke("remove_new_tab_shortcut", { url });
}

/** A user-made bookmark folder — see src-tauri/src/bookmarks/folders.rs.
 * Folders sit alongside the automatic per-site grouping rather than
 * replacing it: a bookmark with no `folderId` is still grouped by its
 * site. */
export interface BookmarkFolder {
  id: string;
  name: string;
  createdAt: number;
  /** A private folder: listed only on the hidden-bookmarks page, and
   * everything filed into it is hidden by that act. With a password set and
   * not entered, these never reach the front end at all. */
  hidden?: boolean;
}

export function getBookmarkFolders(): Promise<BookmarkFolder[]> {
  return invoke("get_bookmark_folders");
}

/** Resolves to the existing folder if one of the same kind already has that
 * name. `hidden` makes a private folder — see BookmarkFolder above. */
export function createBookmarkFolder(name: string, hidden = false): Promise<BookmarkFolder> {
  return invoke("create_bookmark_folder", { name, hidden });
}

/** Moves a folder between private and ordinary, taking its bookmarks with
 * it: they are hidden or restored to match. */
export function setBookmarkFolderHidden(id: string, hidden: boolean): Promise<void> {
  return invoke("set_bookmark_folder_hidden", { id, hidden });
}

export function renameBookmarkFolder(id: string, name: string): Promise<void> {
  return invoke("rename_bookmark_folder", { id, name });
}

/** Deletes the folder only — its bookmarks go back to being unfiled. */
export function deleteBookmarkFolder(id: string): Promise<void> {
  return invoke("delete_bookmark_folder", { id });
}

/** Files bookmarks into `folderId`, or out of every folder when it's null. */
export function setBookmarkFolder(urls: string[], folderId: string | null): Promise<Bookmark[]> {
  return invoke("set_bookmark_folder", { urls, folderId });
}

export interface Bookmark {
  id: string;
  url: string;
  title: string;
  createdAt: number;
  // The folder it was filed into, if any — see BookmarkFolder above.
  folderId?: string | null;
  // Kept off the bookmarks bar and nowhere else — still in the manager, in
  // suggestions, and in an export. Absent in a profile saved before hiding
  // existed, hence optional.
  hidden?: boolean;
}

export function getBookmarks(): Promise<Bookmark[]> {
  return invoke("get_bookmarks");
}

// Both return the full updated list (and the backend also broadcasts it via
// the "bookmarks-changed" event — see lib/bookmarks.ts) so callers don't
// need a separate refetch.
export function addBookmark(url: string, title: string): Promise<Bookmark[]> {
  return invoke("add_bookmark", { url, title });
}

export function removeBookmark(url: string): Promise<Bookmark[]> {
  return invoke("remove_bookmark", { url });
}

// Deletes several at once — one file write and one change event, instead of
// a list that re-renders under the pointer between deletions.
export function removeBookmarks(urls: string[]): Promise<Bookmark[]> {
  return invoke("remove_bookmarks", { urls });
}

/** Optional password on the hidden bookmarks — see
 * src-tauri/src/bookmarks/lock.rs. `enabled` is whether one is set at all;
 * `unlocked` is whether it has been entered since the browser started.
 * While a set password is not entered, hidden bookmarks are not sent to any
 * page at all: not in the list, not in address-bar suggestions. */
export interface HiddenLockStatus {
  enabled: boolean;
  unlocked: boolean;
}

export function getHiddenLockStatus(): Promise<HiddenLockStatus> {
  return invoke("get_hidden_lock_status");
}

/** Resolves to `false` for a wrong password — that is an answer, not an
 * error, so it doesn't reject. */
export function unlockHiddenBookmarks(password: string): Promise<boolean> {
  return invoke("unlock_hidden_bookmarks", { password });
}

export function lockHiddenBookmarks(): Promise<void> {
  return invoke("lock_hidden_bookmarks");
}

/** The password asked for when the browser starts — see
 * src-tauri/src/app_lock.rs. Same shape and same rules as the hidden-bookmarks
 * lock above: `enabled` is whether one is set, `unlocked` whether it has been
 * entered since the browser started. */
export interface AppLockStatus {
  enabled: boolean;
  unlocked: boolean;
}

export function getAppLockStatus(): Promise<AppLockStatus> {
  return invoke("get_app_lock_status");
}

/** Resolves to `false` for a wrong password — an answer, not an error. */
export function unlockApp(password: string): Promise<boolean> {
  return invoke("unlock_app", { password });
}

/** Sets, changes or clears the launch password; `current` is required once
 * one is set, and an empty/absent `next` clears it. */
export function setAppLockPassword(current: string | null, next: string | null): Promise<void> {
  return invoke("set_app_lock_password", { current, next });
}

/** Sets, changes or clears the password. `current` is required once one is
 * set; an empty/absent `next` clears it. Rejects with a message if
 * `current` is wrong. */
export function setHiddenLockPassword(current: string | null, next: string | null): Promise<void> {
  return invoke("set_hidden_lock_password", { current, next });
}

// Takes bookmarks off the bookmarks bar (or puts them back) without
// deleting anything. A list, because the bar's chips are per site: hiding
// one chip hides every bookmark behind it.
/** Gives a saved bookmark a new name; the address stays as it is. */
export function renameBookmark(url: string, title: string): Promise<Bookmark[]> {
  return invoke("rename_bookmark", { url, title });
}

export function setBookmarksHidden(urls: string[], hidden: boolean): Promise<Bookmark[]> {
  return invoke("set_bookmarks_hidden", { urls, hidden });
}

// Netscape Bookmark File Format (.html) — the same format every major
// browser's own bookmark export/import uses, so files round-trip with real
// browsers too. Both prompt for a file natively; resolve to `null`/`0` if
// the user cancels rather than rejecting.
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
  /** Bytes downloaded so far. */
  receivedBytes: number;
  /** `null` until the server's response reveals a size (or forever, for a
   * chunked/unknown-length response). */
  totalBytes: number | null;
  /** Whether the server's response indicated Range-request support —
   * purely informational (resume always tries a Range request regardless
   * and falls back gracefully if the server ignores it). `null` if not yet
   * known (no response received, or restored from a previous session). */
  supportsRange: boolean | null;
  /** Transferred by the engine itself (a file the page generated, or one
   * answering a form): cannot be paused, resumed or fetched again. */
  byEngine?: boolean;
  /** Why this file deserves a warning, when it does and the setting is on:
   * a program wearing a document's extension, a program, or a file fetched
   * over plain http. Worked out by the backend on every listing. */
  risk?: "disguised" | "program" | "insecure" | null;
  /** How the bytes are fetched. Anything but "direct" is a media job (a
   * stream put together from segments, or a page handed to yt-dlp): it cannot
   * continue from a partial file, so resuming it starts it over. */
  source?: DownloadSource;
  /** Why it stopped, as a short code: "http_403", "html_response", "drm",
   * "tool_failed_ffmpeg", … — turned into words by the downloads page. */
  error?: string | null;
  /** The one line of evidence behind `error` (a status line, a content type,
   * the last thing a tool printed). */
  detail?: string | null;
  /** What a media job is doing besides moving bytes: "fetching-ffmpeg" or
   * "fetching-ytdlp" while a helper program is being downloaded. */
  note?: string | null;
  /** The page the stream was found on. */
  pageUrl?: string | null;
}

export type DownloadSource = "direct" | "hls" | "dash" | "page";

// The backend broadcasts "downloads-changed" whenever a download
// starts/finishes or the list is cleared/edited, and "download-progress"
// (throttled) with live byte counts while one is in flight — see
// src-tauri/src/downloads/native.rs and src-tauri/src/commands/downloads.rs.
// Both are broadcast app-wide (not scoped to "main") so the overlay
// webview's dropdown menu can react too, not just the main chrome.
export function getDownloads(): Promise<DownloadEntry[]> {
  return invoke("get_downloads");
}

export function clearDownloads(): Promise<void> {
  return invoke("clear_downloads");
}

export function removeDownload(id: string): Promise<void> {
  return invoke("remove_download", { id });
}

// Stops the transfer and deletes its partial file, marking it "cancelled"
// (kept in history, not removed) — see cancel_download in
// src-tauri/src/commands/downloads.rs. Use this instead of removeDownload
// for entries whose state is "inProgress"/"paused"/"interrupted".
export function cancelDownload(id: string): Promise<void> {
  return invoke("cancel_download", { id });
}

// Stops the transfer without deleting anything — resumeDownload continues
// from exactly where this left off (via an HTTP Range request where the
// server supports it).
export function pauseDownload(id: string): Promise<void> {
  return invoke("pause_download", { id });
}

// Re-starts a "paused"/"interrupted"/"failed" download from its partial
// file rather than from scratch.
export function resumeDownload(id: string): Promise<void> {
  return invoke("resume_download", { id });
}

export function showDownloadInFolder(path: string): Promise<void> {
  return invoke("show_download_in_folder", { path });
}

// A stream a tab's page has loaded — a video file, an HLS playlist, a DASH
// manifest — noticed as it went by. Mirrors MediaCandidate in
// src-tauri/src/downloads/media.rs; the backend announces new ones with the
// "media-sniffed" event ({ tabId, count }).
export type MediaKind = "direct" | "hls" | "dash";

export interface MediaCandidate {
  id: string;
  url: string;
  kind: MediaKind;
  contentType: string;
  /** Bytes, when the response said. */
  size: number | null;
  pageUrl: string;
  detectedAt: number;
}

export interface MediaVariant {
  url: string;
  /** "1080p", or a bitrate when the playlist gives no resolution. */
  label: string;
  bandwidth: number;
  height: number | null;
}

/** What reading a stream's playlist turned up. `protection` is set when the
 * stream cannot be downloaded: "drm" (a content-protection system) or
 * "unsupported" (an encryption that is not undone). */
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
  /** A stream from `getTabMedia`; leave out together with `page: true` to
   * download the page's video through yt-dlp. */
  candidateId?: string;
  /** The quality picked from an HLS master playlist (`MediaVariant.url`). */
  variantUrl?: string;
  page?: boolean;
  pageUrl?: string;
  title?: string;
  incognito?: boolean;
}

/** Starts the download and resolves with the new download's id. */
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

// Splits the content area across `panes` (fractions of it, 0-1) — each
// shows a different tab simultaneously, every other open tab is hidden. See
// lib/splitView.ts and src-tauri/src/commands/tabs.rs::set_split_panes.
export function setSplitPanes(panes: SplitPane[]): Promise<void> {
  return invoke("set_split_panes", { panes });
}

// Leaves split view — the last-active tab fills the whole content area again.
export function clearSplitPanes(): Promise<void> {
  return invoke("clear_split_panes");
}

// Mirrors TabGroup in src-tauri/src/tab_groups/storage.rs.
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

// Replaces the whole persisted group list — see TabSystemContext.tsx, which
// owns the authoritative in-memory list and just needs somewhere to persist it.
export function saveTabGroups(groups: TabGroup[]): Promise<void> {
  return invoke("save_tab_groups", { groups });
}

// Mirrors WorkspaceGroup/WorkspaceTab in src-tauri/src/workspaces/session.rs.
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
  /** References a WorkspaceGroupData.id in the same Session. */
  groupId: string | null;
}

// Mirrors workspaces::session::Session — the single auto-saved "last
// session" snapshot, overwritten on every window close (see
// TabSystemContext.tsx's onCloseRequested handler) and read back on launch
// if settings.restoreLastSessionOnLaunch is on.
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

// Mirrors reader_mode::ReadingBlock in src-tauri/src/reader_mode.rs (serde
// internally-tagged on "type"). Plain-text fields only — never raw HTML —
// so ReadingPanel.tsx can build real DOM nodes from these without ever
// needing dangerouslySetInnerHTML on page-supplied content.
export type ReadingBlock =
  | { type: "heading"; level: number; text: string }
  | { type: "paragraph"; text: string }
  | { type: "listItem"; text: string }
  | { type: "quote"; text: string }
  | { type: "image"; src: string; alt: string };

// Mirrors reader_mode::ReadingModeContent (serde camelCase). Broadcast as
// the "reading-mode-content" event once extraction finishes in the tab's
// own webview — see openReadingMode below.
export interface ReadingModeContent {
  tabId: string;
  title: string;
  siteName: string;
  blocks: ReadingBlock[];
}

// Opens the reading-mode side panel for tab `id` and kicks off extraction
// in that tab's webview. Resolves once the request has been sent, not once
// content is ready — listen for the "reading-mode-content" event (tabId
// matches `id`) to get the actual result.
export function openReadingMode(id: string): Promise<void> {
  return invoke("open_reading_mode", { id });
}

// Closes the reading-mode side panel, giving the reclaimed width back to
// the content webview.
export function closeReadingMode(): Promise<void> {
  return invoke("close_reading_mode");
}

// Mirrors saved_articles::storage::SavedArticle (serde camelCase). A
// persisted Reading Mode extraction — same ReadingBlock shape the panel
// already renders safely, plus the user's own separate note text. See
// src-tauri/src/saved_articles/storage.rs.
export interface SavedArticle {
  id: string;
  url: string;
  title: string;
  siteName: string;
  blocks: ReadingBlock[];
  note: string;
  savedAt: number;
}

// Persists a Reading Mode extraction — pass whatever the last
// "reading-mode-content" event handed the panel. Re-saving the same URL
// refreshes the snapshot in place (keeping its id and note) rather than
// creating a duplicate.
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

// Whether `url` already has a saved snapshot — drives the reading panel's
// "Save article" button toggling to "Saved".
export function isArticleSaved(url: string): Promise<boolean> {
  return invoke("is_article_saved", { url });
}

export function removeSavedArticle(id: string): Promise<void> {
  return invoke("remove_saved_article", { id });
}

export function updateSavedArticleNote(id: string, note: string): Promise<SavedArticle | null> {
  return invoke("update_saved_article_note", { id, note });
}

// Opens a folder picker and stores the result as Settings.downloadDir.
// Returns the chosen path, or null if the picker was dismissed.
export function pickDownloadDir(): Promise<string | null> {
  return invoke("pick_download_dir");
}

/** This device's sync identity, and when it last managed a sync. */
export interface SyncStatus {
  deviceId: string;
  /** Milliseconds since the epoch, or 0 for "never". */
  lastSyncAt: number;
}

/** What one sync did — see src-tauri/src/sync/mod.rs. */
export interface SyncReport {
  at: number;
  /** Other devices whose file was found and could be read. */
  peers: number;
  /** Files found but unreadable: a wrong passphrase, or a newer version. */
  unreadable: number;
  bookmarksAdded: number;
  bookmarksRemoved: number;
  foldersAdded: number;
  historyAdded: number;
}

/** What checking one bookmark found — see
 * src-tauri/src/bookmarks/link_check.rs, which explains why only `gone` is
 * treated as broken. */
export type LinkStatus = "ok" | "gone" | "unclear" | "unreachable";

export interface LinkCheckResult {
  id: string;
  url: string;
  title: string;
  status: LinkStatus;
  /** The HTTP code, when there was one. */
  httpStatus: number | null;
}

/** Requests every bookmark and reports which no longer lead anywhere.
 * Slow by nature — it is one request per bookmark. */
export function checkBookmarkLinks(): Promise<LinkCheckResult[]> {
  return invoke("check_bookmark_links");
}

/** A feed a page declares in its <head> — see src-tauri/src/feeds.rs.
 * Discovery only: nothing here subscribes to or reads a feed. */
export interface Feed {
  url: string;
  title: string;
}

/** The feeds known for a tab right now. Also arrives unprompted as a
 * "tab-feeds-changed" event on every page load. */
export function getPageFeeds(id: string): Promise<Feed[]> {
  return invoke("get_page_feeds", { id });
}

/** A tab's chosen playback speed and volume. Either may be null, meaning
 * the page's own value is left alone — which is not the same as 1. */
export interface TabMediaSettings {
  rate: number | null;
  /** 0..1, independent of muting: a muted tab keeps its level. */
  volume: number | null;
}

export function getTabMediaSettings(id: string): Promise<TabMediaSettings> {
  return invoke("get_tab_media_settings", { id });
}

/** Sets playback speed; null hands the page back its own. */
export function setTabPlaybackRate(id: string, rate: number | null): Promise<void> {
  return invoke("set_tab_playback_rate", { id, rate });
}

/** Sets volume 0..1; null hands the page back its own. */
export function setTabVolume(id: string, volume: number | null): Promise<void> {
  return invoke("set_tab_volume", { id, volume });
}

/** Reloads a tab every `intervalSeconds`; null or 0 stops it. Not persisted
 * across restarts — see src-tauri/src/commands/tabs.rs. */
export function setTabAutoReload(id: string, intervalSeconds: number | null): Promise<void> {
  return invoke("set_tab_auto_reload", { id, intervalSeconds });
}

export function getTabAutoReload(id: string): Promise<number | null> {
  return invoke("get_tab_auto_reload", { id });
}

/** Runs a `javascript:` bookmark in a tab.
 *
 * Takes the bookmark's *id*, not its code: Rust looks the source up in the
 * bookmark store, so nothing that is not a saved bookmark can be run this
 * way. `javascript:` stays un-navigable everywhere else — see
 * src-tauri/src/commands/bookmarks.rs. */
export function runBookmarklet(tabId: string, bookmarkId: string): Promise<void> {
  return invoke("run_bookmarklet", { tabId, bookmarkId });
}

/** Whether a bookmark is a bookmarklet rather than a page. */
export function isBookmarklet(url: string): boolean {
  // Read the way a URL parser reads the scheme: leading control characters and
  // spaces are dropped, tabs and line breaks are ignored anywhere, and case
  // does not matter -- `JavaScript:`, ` javascript:` and `java\tscript:` all
  // run script when put in an anchor's href.
  // eslint-disable-next-line no-control-regex
  const flat = url.replace(/^[\u0000- ]+/, "").replace(/[\t\n\r]/g, "");
  return flat.slice(0, 11).toLowerCase() === "javascript:";
}

/** A page whose stored text matched a search — see src-tauri/src/page_index. */
export interface PageTextHit {
  url: string;
  title: string;
  /** Context around the match, ellipsised on whichever side was cut. */
  snippet: string;
  indexedAt: number;
}

/** Searches the text of visited pages. Empty unless indexPageText is on and
 * pages have been visited since it was switched on. */
export function searchPageText(query: string, limit = 50): Promise<PageTextHit[]> {
  return invoke("search_page_text", { query, limit });
}

/** Empties the page-text index without touching history. */
export function clearPageTextIndex(): Promise<void> {
  return invoke("clear_page_text_index");
}

export function getSyncStatus(): Promise<SyncStatus> {
  return invoke("get_sync_status");
}

/** Syncs now rather than waiting for the interval. Rejects with a message
 * meant to be shown when there is nothing to sync through. */
export function syncNow(): Promise<SyncReport> {
  return invoke("sync_now");
}

/** Opens a folder picker; the choice is saved as syncFolder by Rust. Null if
 * the dialog was dismissed. */
export function pickSyncFolder(): Promise<string | null> {
  return invoke("pick_sync_folder");
}

/** Kinds accepted by clearBrowsingData. */
export type ClearDataKind = "history" | "downloads" | "cookies" | "cache" | "site-data";
/** Time ranges accepted by clearBrowsingData; anything else means everything. */
export type ClearDataRange = "hour" | "day" | "week" | "month" | "all";

// Clears the selected kinds of browsing data over the selected range — see
// src-tauri/src/commands/privacy.rs.
export function clearBrowsingData(
  kinds: ClearDataKind[],
  range: ClearDataRange,
): Promise<void> {
  return invoke("clear_browsing_data", { kinds, range });
}

/** Another browser on this machine whose bookmarks can be imported. */
export interface ImportSource {
  id: string;
  label: string;
  count: number;
}

// Other Chromium-based browsers installed here that have bookmarks to offer.
export function listImportSources(): Promise<ImportSource[]> {
  return invoke("list_import_sources");
}

// Copies one browser's bookmarks in; resolves with how many were new.
/** What an import from another browser brought in. */
export interface BrowserImportResult {
  bookmarks: number;
  history: number;
}

/** Bookmarks and recent history from another installed browser, in one go. */
export function importFromBrowser(source: string): Promise<BrowserImportResult> {
  return invoke("import_from_browser", { source });
}

// Records the window's position/size for the next launch — see
// src-tauri/src/commands/window.rs. Called on close, before destroy.
export function saveWindowGeometry(): Promise<void> {
  return invoke("save_window_geometry");
}

// Puts the main window on screen. It is created hidden so its first
// appearance is already at its final size with the chrome painted into it,
// instead of an empty transparent rectangle that then animates out to full
// screen — see commands::window::reveal_main_window. Safe to call more than
// once; the backend acts on the first call only, and reveals the window
// anyway on a timer if this never arrives.
export function signalChromeReady(): Promise<void> {
  return invoke("chrome_ready");
}

// Registers Drift with Windows as a browser and opens the Default apps
// page — see src-tauri/src/default_browser.rs for why it can't just set it.
export function makeDefaultBrowser(): Promise<void> {
  return invoke("make_default_browser");
}

/** The task manager's "End process" — see src-tauri/src/commands/memory.rs. */
export function endTabProcess(id: string): Promise<void> {
  return invoke("end_tab_process", { id });
}

// ---- Themes installed from outside --------------------------------------
// Mirrors `commands::themes::ThemeInfo` (the manifest of src-tauri/src/themes.rs
// plus two flags). A theme is a palette and a scene; see lib/themePacks.ts.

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

/** Asks for a theme's folder with the system's picker and installs it; `null`
 * when the picker was dismissed. Rejects with the reason a folder was refused. */
export function pickAndInstallTheme(): Promise<ThemeInfo | null> {
  return invoke("pick_and_install_theme");
}

export function removeTheme(id: string): Promise<boolean> {
  return invoke("remove_theme", { id });
}

/** The scene as a `data:` URL for an `<img>`. */
export function getThemeScene(id: string): Promise<string | null> {
  return invoke("get_theme_scene", { id });
}

export function getThemePreview(id: string): Promise<string | null> {
  return invoke("get_theme_preview", { id });
}
