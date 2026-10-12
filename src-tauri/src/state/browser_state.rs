use parking_lot::Mutex;
use std::collections::{HashMap, HashSet, VecDeque};

use serde::Deserialize;
use tokio::sync::oneshot;

use crate::permissions::storage::PermissionKind;
use crate::settings::storage::{Settings, SettingsPatch, TabLayout};

use super::tab_state::{TabActivity, TabInfo};

/// A permission request left pending (`PermissionValue::Ask`) while waiting
/// on the user — see `permissions::native::install` and
/// `commands::permissions::respond_to_permission`. Holds the COM args/
/// deferral as raw pointers (via `Interface::into_raw`) rather than their
/// typed `windows`-crate wrappers because those wrappers aren't `Send`, and
/// this struct has to sit in a `Mutex` on `BrowserState` and be moved into a
/// `run_on_main_thread` closure by a Tauri command potentially running on a
/// different thread than the one that received the request. Reconstructed
/// via `Interface::from_raw` (which takes ownership back, releasing the COM
/// reference on drop) exactly *once* — either in `respond_to_permission`
/// when the user answers, or in one of
/// `permissions::native`'s cleanup paths when the request is abandoned.
/// Taking the entry out of the map under the lock is what guarantees the
/// "exactly once" part: whichever path removes it owns the pointers.
pub struct PendingPermission {
    pub args_raw: isize,
    pub deferral_raw: isize,
    pub origin: String,
    pub kind: PermissionKind,
    /// Which tab raised this request, so closing that tab can release the
    /// COM references instead of stranding them (the prompt UI dies with
    /// the tab, so nothing could ever answer it afterwards).
    pub tab_id: String,
    /// Raised from a private tab. Its answer is applied to this request only:
    /// remembering it would write the site, and what was allowed it, to
    /// `permissions.json` and to the ordinary profile.
    pub incognito: bool,
    /// When the request was raised, for the abandoned-request sweep — a
    /// prompt the user simply ignores would otherwise pin its deferral and
    /// args for the lifetime of the process.
    pub requested_at: std::time::Instant,
}

/// One pane of an active split-screen layout — which tab fills it, and
/// where, as *fractions* of the content area (0.0-1.0) rather than absolute
/// pixels, so the same layout can be reapplied after a window resize without
/// the frontend having to resend it (see `reposition_all_tabs` in
/// commands/tabs.rs, which reads this on every resize).
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SplitPane {
    pub tab_id: String,
    pub left_frac: f64,
    pub top_frac: f64,
    pub width_frac: f64,
    pub height_frac: f64,
}

const TITLEBAR_HEIGHT: f64 = 44.0;
const TOOLBAR_HEIGHT: f64 = 44.0;
const BOOKMARKS_BAR_HEIGHT: f64 = 36.0;
/// Pixels shaved off every chrome row by `Settings::compact_ui`. Must match
/// `COMPACT_ROW_TRIM_PX` in `src/lib/chromeMetrics.ts`.
const COMPACT_ROW_TRIM: f64 = 12.0;

/// Width of the reading-mode side panel, reserved as a *right* inset on the
/// content webview whenever `BrowserState::reading_panel_open` is set — see
/// `commands::tabs::content_size`. Must match `READING_PANEL_WIDTH_PX` in
/// `src/lib/chromeMetrics.ts`, which `ReadingPanel.tsx` renders into on the
/// chrome side of that same reserved strip.
pub const READING_PANEL_WIDTH: f64 = 400.0;

/// Which edge of the content area the Insight (developer tools) panel is
/// docked to, as in Chrome's DevTools.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum DockSide {
    Left,
    Right,
    Bottom,
}

/// Where an open Insight panel sits and how much of the content area it
/// takes — width when docked to a side, height when docked to the bottom.
/// Docked rather than floating so the page being inspected stays visible
/// and interactive next to it. See `commands::tabs::content_size`, which
/// takes it off the content webview, and App.tsx, which draws the panel into
/// the strip that frees.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct InsightDock {
    pub side: DockSide,
    pub size: f64,
}

/// Command line every WebView2 in this process is created with.
///
/// **Must match `additionalBrowserArgs` in `tauri.conf.json` exactly.** All
/// webviews in a process share one browser environment, and the runtime
/// refuses to create a webview whose options differ from the environment
/// already in use — with `0x8007139F` ("the group or resource is not in the
/// correct state"). Setting these arguments on the main window alone did
/// exactly that: the *overlay* webview failed to create, and with it went
/// every dropdown in the browser — the "More" menu, the theme picker,
/// address-bar suggestions, tab context menus.
///
/// The arguments themselves: the first three are the runtime's own defaults
/// (which specifying anything at all replaces, so they have to be repeated),
/// then two that keep the engine rendering a window it thinks is hidden or
/// occluded — which is what a Picture-in-Picture window playing on top of a
/// minimized browser depends on — and finally the two that turn DNS-over-
/// HTTPS off.
///
/// That last pair is not a preference about privacy, it is about the browser
/// resolving names at all. Chromium's default DoH mode is "automatic": when
/// the system resolver is one it recognises as also offering DoH — 8.8.8.8,
/// 1.1.1.1 and 9.9.9.9 are all on its built-in list — it stops sending
/// ordinary DNS and talks to that provider over HTTPS instead. Where those
/// HTTPS endpoints are blackholed rather than refused (they accept the TCP
/// connection and then never answer, which is what deep packet inspection
/// does to DoH in several countries), every name lookup in the browser hangs
/// and then fails as ERR_NAME_NOT_RESOLVED — while every other program on the
/// machine resolves fine over plain port 53. Measured on the machine this was
/// found on: `curl https://dns.google/dns-query` and the Cloudflare and Quad9
/// equivalents all timed out at 12s, while ordinary HTTPS to the same hosts
/// answered 200 in half a second.
///
/// Turning DoH off puts this browser back on the system resolver, which is
/// what every other application on the machine already uses. It costs the
/// encryption of the lookups themselves; it buys a browser that opens pages.
/// Somebody who wants DoH back has it through their operating system's own
/// setting, where it applies to everything rather than to this one program.
/// `msSmartScreenProtection` is deliberately *not* in this list, though it
/// used to be — carried along with the two `ms*OOUI` flags it sits next to in
/// the runtime's defaults rather than chosen. SmartScreen is Microsoft's
/// reputation check on navigations and downloads, and switching it off is
/// exactly the wrong trade for a browser: it is the layer that catches a
/// phishing host or a freshly-signed dropper that no static list has yet.
/// This browser ships its own `security::ThreatList`, but that is a
/// periodically-refreshed list of known-bad hosts, not a reputation service,
/// and it was the only thing left. The cost of turning SmartScreen back on
/// is nothing this comment's other flags depend on — it is independent of
/// the PiP-related pair and of the DoH decision below.
///
/// `--autoplay-policy=no-user-gesture-required` hands the autoplay decision
/// to this browser's own control (`crate::autoplay`, the "Block autoplay"
/// setting and per-site rules). Chromium's built-in policy lets a page play
/// sound unprompted only once the person has interacted with it — or, in
/// Chrome, when the site's media-engagement history says they usually want
/// it to. WebView2 keeps no such history, so a YouTube video opened by link,
/// from the address bar or from a restored session was refused its `play()`
/// and sat paused, where the same video in Chrome just started — invisibly,
/// with the browser's own autoplay setting switched off.
pub const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,CalculateNativeWinOcclusion,DnsOverHttps,DnsOverHttpsUpgrade --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --autoplay-policy=no-user-gesture-required";

/// The arguments every webview in this process is created with.
///
/// Fixed once, at startup, and used by *every* call site — tabs, the
/// overlay, plugin hosts, site-app windows. WebView2 builds one environment
/// per process from the arguments of the first webview created in it, and
/// hands every later webview that same environment: arguments that disagree
/// are at best ignored and at worst refuse the creation outright. So this
/// cannot vary per webview, and a setting that feeds it cannot take effect
/// until the next launch. `init` is called once in `lib.rs`'s setup; anything
/// asking before that gets the plain defaults.
static BROWSER_ARGS_FOR_SESSION: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// Fixes the arguments for this process. Later calls are ignored — which is
/// the point.
pub fn init_browser_args(minimum_font_size: u32) {
    let _ = BROWSER_ARGS_FOR_SESSION.set(browser_args_for(minimum_font_size));
}

/// What every webview builder passes to `additional_browser_args`.
pub fn session_browser_args() -> &'static str {
    BROWSER_ARGS_FOR_SESSION
        .get()
        .map(String::as_str)
        .unwrap_or(BROWSER_ARGS)
}

/// `BROWSER_ARGS` plus a minimum font size, when one has been asked for.
///
/// Enforced by the engine (`--blink-settings=minimumFontSize`) rather than
/// by injected CSS, and that is the whole reason this is worth having: CSS
/// cannot express "no text smaller than this". A stylesheet can only set
/// sizes it names, so a script would have to walk every element, read its
/// computed size and write an inline override — expensive on a large page,
/// wrong again the moment the page re-renders, and defeated by any rule with
/// `!important`. Blink applies the floor while laying text out, which is
/// both free and complete.
///
/// The cost of doing it here: the arguments are fixed for the whole process
/// (see `BROWSER_ARGS_FOR_SESSION`), so changing the setting takes effect on
/// the next launch. The settings UI says so rather than pretending otherwise.
fn browser_args_for(minimum_font_size: u32) -> String {
    // No `--user-agent` here, though it would put Drift's identity on a tab's
    // first request: WebView2 refuses a webview whose arguments differ from
    // the ones its environment was made with (0x8007139F, one failed creation
    // on every launch), and the first request is covered anyway by building a
    // tab blank and attaching the request filter before it navigates
    // (`attach_tab_webview`).
    if minimum_font_size == 0 {
        return BROWSER_ARGS.to_string();
    }
    let size = minimum_font_size.clamp(1, 30);
    format!("{BROWSER_ARGS} --blink-settings=minimumFontSize={size},minimumLogicalFontSize={size}")
}

/// Chrome height (top) and left inset reserved for the native content
/// webview. In horizontal mode (the default) the left inset is 0 — tabs
/// live in the titlebar row and content spans the full window width. In
/// vertical mode, the inset is `settings.sidebar_width`, reserving room for
/// `VerticalTabList.tsx`, which App.tsx renders in that same reserved strip
/// on the chrome side — Rust and the chrome document have to agree on this
/// number exactly, or the content webview either overlaps the tab list or
/// leaves a gap.
pub fn layout_metrics(settings: &Settings) -> (f64, f64) {
    let compact = if settings.compact_ui {
        COMPACT_ROW_TRIM
    } else {
        0.0
    };
    let bookmarks_bar = if settings.show_bookmarks_bar {
        BOOKMARKS_BAR_HEIGHT - compact
    } else {
        0.0
    };
    let chrome_height = match settings.tab_layout {
        TabLayout::Horizontal => {
            (TITLEBAR_HEIGHT - compact) + (TOOLBAR_HEIGHT - compact) + bookmarks_bar
        }
        // No titlebar and no toolbar row: window buttons, navigation, the
        // address bar and the action buttons all live in the sidebar.
        // The bookmarks bar is no row either: it slides in over the page.
        TabLayout::Vertical => 0.0,
    };
    let sidebar_inset = match settings.tab_layout {
        TabLayout::Horizontal => 0.0,
        TabLayout::Vertical => settings.sidebar_width,
    };
    (chrome_height, sidebar_inset)
}

/// Whether a settings patch changes anything `layout_metrics` reads — i.e.
/// whether the native content webviews have to be repositioned.
///
/// Lives here, right under `layout_metrics`, rather than in
/// `commands::settings` where it is used: the two must list the same fields,
/// and the last time they drifted apart the chrome redrew at a new height
/// while the content webview kept its old rect, leaving a transparent strip
/// straight through the window. Anything added to `layout_metrics` above
/// needs adding here in the same edit.
pub fn patch_affects_layout(patch: &SettingsPatch) -> bool {
    patch.tab_layout.is_some()
        || patch.sidebar_width.is_some()
        || patch.show_bookmarks_bar.is_some()
        || patch.compact_ui.is_some()
}

/// A tab's chosen playback speed and volume. `None` for either means the
/// page's own value is left alone.
#[derive(Clone, Copy, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TabMediaSettings {
    pub rate: Option<f64>,
    /// 0.0–1.0, independent of the WebView2-level mute in
    /// `commands::media::set_tab_muted` — a tab can be muted and still have
    /// a level to come back to.
    pub volume: Option<f64>,
}

/// A tab reloading itself on a timer.
#[derive(Clone, Copy, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoReload {
    pub interval_seconds: u32,
    /// When the sweep last reloaded this tab, so the interval is measured
    /// from the reload rather than from the tick that noticed it.
    #[serde(skip)]
    pub last_reload_ms: i64,
}

#[derive(Default)]
pub struct BrowserState {
    pub tabs: Mutex<Vec<TabInfo>>,
    /// The tab in front in each browser window, keyed by window label
    /// (`"main"`, `"win-N"`). See `crate::browser_window`.
    pub active_tabs: Mutex<HashMap<String, String>>,
    /// Which browser window each tab lives in. Absent means `"main"`: every
    /// tab starts there unless it is opened from, or dragged out into,
    /// another window.
    pub tab_windows: Mutex<HashMap<String, String>>,
    /// The browser window most recently focused, for anything that arrives
    /// from outside a window (a link from another program, a media key).
    pub focused_window: Mutex<Option<String>>,
    pub next_id: Mutex<u32>,
    /// Highest `seq` applied so far per tab id by `set_content_overlay`.
    /// Tauri commands run on a thread-pool with no ordering guarantee, so
    /// rapid-fire calls (e.g. a tab preview and the theme dropdown opening
    /// within the same frame) can arrive and complete out of order; without
    /// this, a stale, smaller rect can land *after* the current, larger one
    /// and silently shrink the clipped notch. The frontend stamps every call
    /// with a monotonically increasing counter, and calls that arrive with a
    /// `seq` older than what's already been applied for that tab are dropped.
    pub content_overlay_seq: Mutex<HashMap<String, u64>>,
    /// Highest `seq` *received* per tab id by `set_content_overlay`. Applying
    /// a notch is a synchronous region change plus repaint on the UI thread,
    /// and a fast sweep over the tab strip queued one per tab passed over —
    /// the card trailed the pointer by however long the backlog took. A queued
    /// call whose `seq` is below this has already been superseded and is
    /// skipped, so the backlog collapses to the newest rect.
    pub content_overlay_issued: Mutex<HashMap<String, u64>>,
    /// Empty when not in split view (the normal single-active-tab display).
    /// See `set_split_panes`/`clear_split_panes` in commands/tabs.rs.
    pub split_panes: Mutex<HashMap<String, Vec<SplitPane>>>,
    /// Ids of tabs a *page* opened (`window.open`, a `target="_blank"`
    /// link), as opposed to ones the person opened themselves.
    ///
    /// Exists for one rule: `window.close()` is honoured only for a tab
    /// that script opened in the first place. WebView2 raises
    /// `WindowCloseRequested` for every `window.close()` call regardless,
    /// so without this set the choice was between ignoring the event —
    /// which is what the app did, leaving a web app's own "close" button
    /// dead — and letting any page close a tab the user opened and was
    /// keeping. Chrome draws the line in exactly this place, and so does
    /// this. Entries are removed with the tab in `close_tab`.
    pub script_opened_tabs: Mutex<std::collections::HashSet<String>>,
    /// Tabs built on `about:blank` whose real address has not started loading
    /// yet. A tab opened straight onto a website used to start that request
    /// before its request filter was attached, so the first page went out
    /// unfiltered and with the engine's own identity; it is now built blank,
    /// filtered, and only then sent to the address. While a tab is in here the
    /// blank page's load events are the browser's own business and are not
    /// reported as the page (history, address bar, "loaded"). Taken out by the
    /// first load of a real address, or when the tab closes.
    pub deferred_first_loads: Mutex<std::collections::HashSet<String>>,
    /// Per-tab zoom factor, keyed by tab id. Only holds entries that differ
    /// from the WebView2 default (1.0) isn't required — commands/zoom.rs
    /// just overwrites/removes freely; absence means "use the default".
    /// Reapplied on `PageLoadEvent::Finished` (see commands/tabs.rs's
    /// `on_page_load`) since WebView2 resets a controller's zoom factor back
    /// to 100% on every navigation.
    pub zoom_factors: Mutex<HashMap<String, f64>>,
    /// Per-tab playback speed and volume, keyed by tab id — same shape and
    /// same reasoning as `zoom_factors` above: a navigation builds a new
    /// document and a suspension destroys the webview, so both have to be
    /// re-pushed on every page load (see
    /// `commands::media::apply_media_settings`). Absence means "whatever the
    /// page wants", which is not the same as 1.0: a tab with no entry never
    /// has its players touched at all.
    pub media_settings: Mutex<HashMap<String, TabMediaSettings>>,
    /// Tabs set to reload themselves on a timer, keyed by tab id — see
    /// `commands::tabs::set_tab_auto_reload` and the sweep in `lib.rs`.
    pub auto_reload: Mutex<HashMap<String, AutoReload>>,
    /// Feeds the page in each tab declares — see `crate::feeds`. In memory
    /// only and per tab: this describes the document currently loaded, and
    /// the next navigation replaces it.
    pub page_feeds: Mutex<HashMap<String, Vec<crate::feeds::Feed>>>,
    /// Most-recently-closed tabs, most recent last — capped, in-memory only
    /// (not written to disk, matching Chrome/Edge: reopening via Ctrl+Shift+T
    /// doesn't survive a full app restart). Incognito tabs are never pushed
    /// here, matching how they never write to history either. See
    /// `close_tab`/`reopen_closed_tab` in commands/tabs.rs.
    pub recently_closed: Mutex<VecDeque<TabInfo>>,
    /// Permission requests currently deferred pending a user response,
    /// keyed by a request id minted in `permissions::native::install`. See
    /// `PendingPermission`'s own doc comment for why raw pointers.
    pub pending_permissions: Mutex<HashMap<String, PendingPermission>>,
    /// Tab ids whose content webview has been torn down to free memory —
    /// the `TabInfo` itself is kept in `tabs` (so the tab bar still shows
    /// it), just with no live webview behind it until `resume_tab` rebuilds
    /// one. See `commands::suspension`.
    pub suspended: Mutex<HashSet<String>>,
    /// Per-tab activity signals driving the idle-suspend sweep — see
    /// `TabActivity`'s own doc comment.
    pub activity: Mutex<HashMap<String, TabActivity>>,
    /// Best-effort scroll position + form field values captured right before
    /// a tab is suspended, keyed by tab id, so `resume_tab` can restore them
    /// once the page reloads. Value is a JSON blob produced by
    /// `suspension::CAPTURE_SCRIPT` and consumed by
    /// `suspension::restore_script`.
    pub tab_snapshots: Mutex<HashMap<String, String>>,
    /// One-shot senders that `save_tab_snapshot` signals when a tab's
    /// capture actually arrives, keyed by tab id.
    ///
    /// `suspend_tab_impl` triggers the capture with a fire-and-forget
    /// `eval` and previously just slept a fixed 200ms before tearing the
    /// webview down, which silently lost scroll/form state whenever a busy
    /// page took longer than that. Registering a waiter here turns that
    /// guess into a real acknowledgement: the suspend proceeds the instant
    /// the snapshot lands, and only falls back to a (much more generous)
    /// timeout for pages that will never answer at all — an error page, a
    /// PDF view, or a renderer that is wedged.
    pub snapshot_waiters: Mutex<HashMap<String, oneshot::Sender<()>>>,
    /// Whether the reading-mode side panel is currently open — see
    /// `reader_mode::open_reading_mode`/`close_reading_mode`. Global rather
    /// than per-tab: the panel is one chrome-side UI surface that always
    /// shows whichever tab is active, the same way there's only ever one
    /// active tab at a time.
    pub reading_panel_open: Mutex<HashSet<String>>,
    /// Whether the Insight (developer tools) side panel is currently open —
    /// see `commands::insight::set_insight_panel_open`. Global for the same
    /// reason `reading_panel_open` is: one chrome-side UI surface, always
    /// showing whichever tab is active. Distinct from `insight_enabled_tabs`
    /// below, which is *per-tab* capture state — this one only drives the
    /// content webview's width inset (`commands::tabs::content_size`).
    pub insight_docks: Mutex<HashMap<String, InsightDock>>,
    /// Tab currently in page-triggered fullscreen while *not* in split view
    /// (see `fullscreen::install`), if any.
    ///
    /// Needed because entering fullscreen resizes the OS window, which fires
    /// `WindowEvent::Resized`, which runs `reposition_all_tabs` — and that
    /// would put the tab straight back under the toolbar, undoing the
    /// fullscreen geometry and leaving browser chrome visible over the video.
    /// Recording it here lets repositioning keep the fullscreen rect instead.
    pub fullscreen_tab_id: Mutex<Option<String>>,
    /// Tabs the user has muted (`commands::media::set_tab_muted`).
    ///
    /// Mute is a property of the `ICoreWebView2`, and suspension destroys
    /// that object outright — `resume_tab_impl` builds a brand-new one, which
    /// starts unmuted. Without a record here there was nothing to restore it
    /// from: muting a background tab, letting the idle sweep suspend it, then
    /// switching back gave you audio again while the tab strip still showed
    /// the mute icon. Kept in Rust for the same reason `zoom_factors` is —
    /// the reapply happens in `attach_tab_webview`'s page-load handler, which
    /// has no way to ask the frontend.
    pub muted_tabs: Mutex<HashSet<String>>,
    /// Tabs the developer tools are attached to (`commands::insight::cdp_listen`
    /// adds, `forget_tab` removes) — checked by `adblock::webview_filter`'s
    /// `WebResourceRequested` hook to decide whether to report the requests it
    /// blocks as `devtools-blocked-request`.
    pub insight_enabled_tabs: Mutex<HashSet<String>>,
    /// Tabs the browser itself is about to navigate to one of its own pages.
    ///
    /// `commands::tabs`'s `on_navigation` refuses any navigation naming an
    /// app host (see `url_policy::is_app_host`), because that origin reaches
    /// the whole command surface and a page must never be able to put itself
    /// there. But the browser legitimately does it in one place — the Home
    /// button (`reset_tab_to_newtab`) navigates an existing webview to
    /// `newtab.html` in place rather than building a new one — and the
    /// handler cannot tell that apart from `location.href = ...` in the
    /// page: WebView2's `IsUserInitiated` is false for both, and wry hands
    /// the closure only a URL.
    ///
    /// So the distinction is made explicitly instead: the Rust that starts
    /// such a navigation says so first, and the handler consumes the note.
    /// One navigation per note, removed whether or not it is used, so a
    /// navigation that never happens cannot leave the door open.
    pub app_nav_permits: Mutex<HashSet<String>>,
    /// Tabs currently showing Drift's own network-error page, mapped to the
    /// URL whose navigation failed. That page is served by
    /// `NavigateToString` and so has no URL of its own, which would
    /// otherwise blank the address bar and make Reload retry an empty
    /// document — see `error_page` for the whole story. An entry exists only
    /// while the error page is on screen; the next successful navigation in
    /// that tab removes it.
    pub error_urls: Mutex<HashMap<String, String>>,
    /// Per tab, the `https://` URL Drift guessed for an address typed without
    /// a scheme, while that navigation is in flight. If it fails the way a
    /// site without HTTPS fails, `error_page` retries it once over `http://`
    /// (see `error_page::http_fallback_target`). Taken by the first
    /// `NavigationCompleted` either way, so the retry can never repeat.
    pub http_fallbacks: Mutex<HashMap<String, String>>,
    /// Tabs that have just been asked to open Drift's own Picture-in-Picture
    /// window, with the instant of the request.
    ///
    /// Document PiP creates its window through the same `NewWindowRequested`
    /// path as `window.open`, and this app answers that path by denying the
    /// window and opening a tab instead — which turned the PiP request into
    /// a blank tab. There is nothing in the event itself that distinguishes
    /// a PiP window from any other popup, so the one place that *knows* (the
    /// command that triggers it) leaves this note, and the handler honours
    /// it exactly once. Time-stamped so a request that never materialises
    /// can't leave the next unrelated popup escaping into its own window.
    pub pip_pending: Mutex<HashMap<String, std::time::Instant>>,
    /// When the person last pressed the toolbar's Picture-in-Picture button
    /// on a tab. The frame agents in that tab's pages ask for it
    /// (`pip_frame_allowed`) before handing their video up: a page cannot set
    /// it, so a page cannot make a frame from another site give it a picture.
    pub pip_armed: Mutex<HashMap<String, std::time::Instant>>,
    /// Label of the window currently hosting a tab's Picture-in-Picture
    /// session. Ending the session closes the *document* inside the window
    /// but leaves the window itself standing — an empty white rectangle
    /// floating over everything — so the window has to be destroyed
    /// explicitly, and this is what says which one. Labels carry a counter
    /// rather than being `pip-<tab>`: reopening PiP before the previous
    /// window had finished closing collided on the label, the build failed,
    /// and the fallback path opened an undecorated full-size popup instead.
    pub pip_windows: Mutex<HashMap<String, String>>,
    /// A page the OS asked this browser to open when it started, waiting
    /// for the chrome to come up and claim it (see `take_launch_url`).
    ///
    /// Held rather than opened here because which tab a launch opens with is
    /// the frontend's business: it owns the startup mode, the
    /// session-restore prompt and the tab strip. Rust only knows that
    /// somebody clicked a link in another application.
    pub launch_url: Mutex<Option<String>>,
    /// The host each tab is currently showing a phishing/malware
    /// interstitial for, keyed by tab id — written when
    /// `adblock::webview_filter` serves the warning page, and the only thing
    /// that lets `commands::security::bypass_threat_warning` accept a call.
    ///
    /// The interstitial is served as the response body for the flagged
    /// navigation itself, so it carries the *site's* origin — which means
    /// its "Continue anyway" button can only be granted to every http(s)
    /// origin at once (see `capabilities/page-bridge.json`). Without this
    /// record, any page at all could call that command for its own host and
    /// pre-emptively silence an interstitial it had never been shown: the
    /// bypass lasts for the process lifetime and the threat list refreshes
    /// during it, so a site added to the list an hour later never got
    /// flagged. This says which host the button on screen is actually
    /// offering to bypass.
    pub threat_warnings: Mutex<HashMap<String, String>>,
    /// Tab id -> host whose *page itself* the ad filter refused, i.e. the tab
    /// is showing `warning_page::render_filter_block`. The same guard as
    /// `threat_warnings`: its "Open anyway" button runs on the site's own
    /// origin, so only the tab actually showing it may use it.
    pub filter_block_pages: Mutex<HashMap<String, String>>,
    /// Hosts the reader chose to open despite a filter-list match, for this
    /// session. Their pages load; ads inside them are still filtered.
    pub filter_bypassed_hosts: Mutex<HashSet<String>>,
    /// Set once `security::cleanup::run_startup_cleanup_if_needed` has run
    /// for this process — that sweep is tied to the first tab's webview
    /// becoming available (see its own doc comment for why), and every tab
    /// after the first must not re-run it.
    pub startup_cleanup_done: std::sync::atomic::AtomicBool,
    /// Each renderer process's creation timestamp and cumulative CPU time
    /// (kernel+user, 100ns units), plus the wall-clock instant it was read,
    /// keyed by pid — see `memory::sample`'s CPU attribution. A single
    /// reading can't produce a percentage on its own (CPU% is a *rate*, not
    /// a level the way RSS is), so this is the previous reading each new
    /// sample diffs against; the first sample for a given pid has no prior
    /// entry and reports no CPU figure rather than a fabricated one. The
    /// creation timestamp guards against a subtler case than "no prior
    /// entry": a pid *with* a prior entry that actually belongs to a
    /// different, since-exited process (Windows reused the pid before this
    /// map's once-per-poll pruning caught up) — see `memory::cpu_percent`.
    pub cpu_samples: Mutex<HashMap<u32, (u64, u64, std::time::Instant)>>,
    /// How hard each tab is currently being throttled, keyed by tab id —
    /// see `crate::throttle`. Only tabs above level 0 have an entry, so the
    /// map is empty in the ordinary case where nothing is over its budget.
    ///
    /// Rust's copy of a value that really lives inside the page, which is
    /// what makes it necessary: a navigation builds a new document whose
    /// copy of `THROTTLE_SCRIPT` starts at 0, and only this says what to put
    /// back (`throttle::reapply_after_load`). Same reasoning as
    /// `zoom_factors` and `muted_tabs` above.
    pub throttle_levels: Mutex<HashMap<String, u8>>,
    /// Per-navigation timing, so "why is this page slow" has an answer that
    /// is not a guess — see `crate::adblock::timing`.
    pub navigation_timings: crate::adblock::timing::NavigationTimings,
    /// Ticket counter and apply-lock for `commands::tabs::switch_tab`.
    /// Tauri commands run on a thread-pool with no ordering guarantee (the
    /// same reason `content_overlay_seq` above exists), and `switch_tab` is
    /// `async` — it can `.await` a suspended tab's `resume_tab_impl` — so
    /// holding Ctrl+Tab (OS key-repeat fires every 30-50ms) can have a second
    /// call's `show()`/`hide()` interleave with the first's, leaving a tab
    /// recorded as active with its webview actually hidden. Each call takes
    /// a ticket (incrementing this) right at the start, then re-locks it
    /// immediately before applying any show/hide and holds it for the whole
    /// apply: a call whose ticket no longer matches the value under the lock
    /// has been superseded and returns without touching a webview, and
    /// holding the lock through the apply itself means two calls that both
    /// got past that check can still never interleave their show/hide calls.
    pub switch_tab_seq: Mutex<u64>,

    /// Per-tab async locks serializing `resume_tab_impl`.
    ///
    /// A tab id maps to a lock only while a resume for it might be in
    /// flight; entries are not otherwise cleaned up eagerly, but the map
    /// stays bounded by however many tabs currently exist, not by how many
    /// have ever been resumed. Async (`tokio::sync::Mutex`, not
    /// `parking_lot`) because the critical section it guards spans an
    /// `.await` (`attach_tab_webview`), which a `parking_lot::Mutex` guard
    /// cannot be held across. See `resume_tab_impl`'s doc comment for what
    /// this closes: two overlapping resumes for the same id used to both
    /// reach `attach_tab_webview` and both call `window.add_child` with the
    /// identical webview label.
    pub resume_locks: Mutex<HashMap<String, std::sync::Arc<tokio::sync::Mutex<()>>>>,
}

impl BrowserState {
    /// Every tab the user can currently see.
    ///
    /// Not the same question as "which tab is active": in a split view up to
    /// four pages are on screen at once and only one of them is
    /// `active_tab_id`, and a tab playing into a Picture-in-Picture window is
    /// being watched while its tab sits in the background. Anything that
    /// takes something away from a tab — clamping its timers, tearing its
    /// webview down — has to ask this rather than the active id, or it does
    /// it to a page somebody is looking at.
    ///
    /// Takes three short locks and holds none of them on return, so callers
    /// are free to lock `tabs`/`activity`/`suspended` afterwards.
    pub fn on_screen_tab_ids(&self) -> std::collections::HashSet<String> {
        let mut visible: std::collections::HashSet<String> = self
            .split_panes
            .lock()
            .values()
            .flatten()
            .map(|p| p.tab_id.clone())
            .collect();
        visible.extend(self.pip_windows.lock().keys().cloned());
        visible.extend(self.active_tabs.lock().values().cloned());
        visible
    }

    /// The browser window `tab_id` lives in — see `tab_windows`.
    pub fn window_of(&self, tab_id: &str) -> String {
        self.tab_windows
            .lock()
            .get(tab_id)
            .cloned()
            .unwrap_or_else(|| crate::browser_window::MAIN.to_string())
    }

    /// The tab in front in `window`, if it has one.
    pub fn active_in(&self, window: &str) -> Option<String> {
        self.active_tabs.lock().get(window).cloned()
    }

    pub fn set_active_in(&self, window: &str, tab_id: Option<String>) {
        let mut active = self.active_tabs.lock();
        match tab_id {
            Some(id) => {
                active.insert(window.to_string(), id);
            }
            None => {
                active.remove(window);
            }
        }
    }

    /// Some tab in front of some window — the first window's when it has
    /// one. For profile-wide WebView2 APIs (cookies, permissions) that only
    /// need a live webview to be reached through.
    pub fn any_active_tab(&self) -> Option<String> {
        let active = self.active_tabs.lock();
        active
            .get(crate::browser_window::MAIN)
            .or_else(|| active.values().next())
            .cloned()
    }

    /// `any_active_tab`, preferring one that is not private. A private tab's
    /// webview reaches the throwaway private store, so using it for the
    /// cookie manager or the permission store of the ordinary profile listed
    /// and cleared the wrong jar -- and showed private sites in an ordinary
    /// page. Falls back to any tab only when every tab in front is private.
    pub fn any_ordinary_active_tab(&self) -> Option<String> {
        let candidates: Vec<String> = {
            let active = self.active_tabs.lock();
            let mut ids: Vec<String> = Vec::new();
            if let Some(main) = active.get(crate::browser_window::MAIN) {
                ids.push(main.clone());
            }
            ids.extend(active.values().cloned());
            ids
        };
        let tabs = self.tabs.lock();
        let ordinary = candidates
            .iter()
            .find(|id| tabs.iter().any(|t| &t.id == *id && !t.incognito))
            .cloned();
        drop(tabs);
        ordinary.or_else(|| candidates.into_iter().next())
    }

    /// Whether `tab_id` is the tab in front of its own window.
    pub fn is_active_tab(&self, tab_id: &str) -> bool {
        let window = self.window_of(tab_id);
        self.active_in(&window).as_deref() == Some(tab_id)
    }

    /// `window`'s split panes; empty when it is not split.
    pub fn panes_in(&self, window: &str) -> Vec<SplitPane> {
        self.split_panes
            .lock()
            .get(window)
            .cloned()
            .unwrap_or_default()
    }

    /// The window `tab_id`'s split pane belongs to, if it is in one.
    pub fn split_window_of(&self, tab_id: &str) -> Option<String> {
        self.split_panes
            .lock()
            .iter()
            .find(|(_, panes)| panes.iter().any(|p| p.tab_id == tab_id))
            .map(|(window, _)| window.clone())
    }

    /// The tabs in `window`, in strip order.
    pub fn tabs_in(&self, window: &str) -> Vec<TabInfo> {
        // Copied out rather than held: other paths lock `tabs` first and
        // then ask `window_of`, and holding both here in the other order
        // would be a deadlock waiting to happen.
        let windows = self.tab_windows.lock().clone();
        self.tabs
            .lock()
            .iter()
            .filter(|tab| {
                windows
                    .get(&tab.id)
                    .map_or(window == crate::browser_window::MAIN, |w| w == window)
            })
            .cloned()
            .collect()
    }

    /// Registers interest in `id`'s next state capture and returns the
    /// receiver to await. Replacing an existing waiter (two suspends racing
    /// for one tab) drops the old sender, which resolves that waiter's
    /// receiver immediately rather than stranding it.
    pub fn register_snapshot_waiter(&self, id: &str) -> oneshot::Receiver<()> {
        let (tx, rx) = oneshot::channel();
        self.snapshot_waiters.lock().insert(id.to_string(), tx);
        rx
    }

    /// Wakes `id`'s snapshot waiter, if any. No-op when nothing is waiting —
    /// which `commands::suspension::save_tab_snapshot` also treats as reason
    /// enough to drop the call outright, since the only legitimate caller
    /// (`suspend_tab_impl`'s `eval`) always registers a waiter first.
    pub fn signal_snapshot(&self, id: &str) {
        if let Some(waiter) = self.snapshot_waiters.lock().remove(id) {
            let _ = waiter.send(());
        }
    }

    pub fn clear_snapshot_waiter(&self, id: &str) {
        self.snapshot_waiters.lock().remove(id);
    }

    /// The lock `resume_tab_impl` must hold for the whole time it might be
    /// rebuilding `id`'s webview. Shared (`Arc`) rather than looked up fresh
    /// each time, since the caller needs to hold the *same* lock instance
    /// across an `.await` — re-fetching from the map after the await could
    /// return a different (already-unlocked) instance if a concurrent call
    /// had removed and re-inserted one in between.
    pub fn resume_lock(&self, id: &str) -> std::sync::Arc<tokio::sync::Mutex<()>> {
        self.resume_locks
            .lock()
            .entry(id.to_string())
            .or_insert_with(|| std::sync::Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }

    /// Marks `id` suspended, but only while it is still an open tab, and
    /// atomically with respect to that check.
    ///
    /// Returns whether the tab was still present (and is now marked). Doing
    /// the check and the insert as two separate lock acquisitions let
    /// `close_tab` slip between them — it clears `suspended` *before* it
    /// removes from `tabs` — leaving a `suspended` entry for a tab that no
    /// longer exists and that nothing would ever remove. Both this and
    /// `close_tab` take `tabs` before `suspended`, so the nesting is
    /// deadlock-free.
    pub fn mark_suspended_if_open(&self, id: &str) -> bool {
        let tabs = self.tabs.lock();
        if !tabs.iter().any(|t| t.id == id) {
            return false;
        }
        self.suspended.lock().insert(id.to_string());
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tab(id: &str) -> TabInfo {
        TabInfo {
            id: id.to_string(),
            url: "https://example.com".into(),
            title: "example.com".into(),
            incognito: false,
        }
    }

    /// H1: the suspend path must learn about a capture the moment it lands,
    /// rather than sleeping a fixed interval and hoping.
    #[tokio::test]
    async fn snapshot_waiter_resolves_when_the_capture_arrives() {
        let state = BrowserState::default();
        let rx = state.register_snapshot_waiter("1");
        state.signal_snapshot("1");
        assert!(rx.await.is_ok(), "waiter was not woken by the capture");
        assert!(
            state.snapshot_waiters.lock().is_empty(),
            "signalling must consume the waiter"
        );
    }

    /// A page that never answers must not wake the waiter, so the timeout
    /// in `suspend_tab_impl` is what ends the wait.
    #[tokio::test]
    async fn snapshot_waiter_stays_pending_without_a_capture() {
        let state = BrowserState::default();
        let mut rx = state.register_snapshot_waiter("1");
        assert!(
            rx.try_recv().is_err(),
            "waiter resolved with no capture reported"
        );
        state.signal_snapshot("other-tab");
        assert!(
            rx.try_recv().is_err(),
            "a different tab's capture woke this waiter"
        );
    }

    /// Dropping the sender (tab closed mid-suspend) must end the wait
    /// immediately rather than leaving it to time out.
    #[tokio::test]
    async fn clearing_a_waiter_ends_the_wait_at_once() {
        let state = BrowserState::default();
        let rx = state.register_snapshot_waiter("1");
        state.clear_snapshot_waiter("1");
        assert!(
            rx.await.is_err(),
            "cleared waiter should resolve as cancelled"
        );
    }

    #[tokio::test]
    async fn re_registering_a_waiter_releases_the_previous_one() {
        let state = BrowserState::default();
        let first = state.register_snapshot_waiter("1");
        let second = state.register_snapshot_waiter("1");
        assert!(first.await.is_err(), "displaced waiter must not hang");
        state.signal_snapshot("1");
        assert!(
            second.await.is_ok(),
            "newest waiter should receive the capture"
        );
    }

    /// M2: marking a tab suspended is only valid while it is still open.
    #[test]
    fn mark_suspended_only_applies_to_an_open_tab() {
        let state = BrowserState::default();
        state.tabs.lock().push(tab("1"));

        assert!(state.mark_suspended_if_open("1"));
        assert!(state.suspended.lock().contains("1"));

        assert!(
            !state.mark_suspended_if_open("2"),
            "a tab that was never open must not be markable"
        );
        assert!(
            !state.suspended.lock().contains("2"),
            "marking an absent tab leaked a suspended entry"
        );
    }

    /// The exact leak the audit found: a tab removed from `tabs` (as
    /// `close_tab` does) must not be able to acquire a `suspended` entry
    /// afterwards, since nothing would ever clean it up.
    #[test]
    fn closing_a_tab_prevents_a_late_suspend_from_leaking_an_entry() {
        let state = BrowserState::default();
        state.tabs.lock().push(tab("1"));

        {
            let mut tabs = state.tabs.lock();
            state.suspended.lock().remove("1");
            tabs.retain(|t| t.id != "1");
        }

        assert!(!state.mark_suspended_if_open("1"));
        assert!(
            state.suspended.lock().is_empty(),
            "suspended entry leaked for a closed tab"
        );
    }

    /// Concurrent close and suspend must never leave a `suspended` entry
    /// without a matching tab, whichever order they interleave in.
    #[test]
    fn concurrent_close_and_suspend_never_strand_an_entry() {
        for _ in 0..300 {
            let state = std::sync::Arc::new(BrowserState::default());
            state.tabs.lock().push(tab("1"));

            let closer = {
                let state = state.clone();
                std::thread::spawn(move || {
                    let mut tabs = state.tabs.lock();
                    state.suspended.lock().remove("1");
                    tabs.retain(|t| t.id != "1");
                })
            };
            let suspender = {
                let state = state.clone();
                std::thread::spawn(move || state.mark_suspended_if_open("1"))
            };

            closer.join().unwrap();
            suspender.join().unwrap();

            let tab_exists = !state.tabs.lock().is_empty();
            let is_suspended = state.suspended.lock().contains("1");
            assert!(
                !is_suspended || tab_exists,
                "suspended entry stranded for a tab that no longer exists"
            );
        }
    }
}

/// Guards the one thing about the main window that cannot be checked by
/// reading the code: that `tauri.conf.json` does not create it.
///
/// WebView2 builds one environment per user-data folder and refuses any later
/// webview in it whose arguments disagree, with `0x8007139F`; webviews in
/// different folders do not share browser or GPU processes at all. A window
/// created from the config lands in the default folder with the config's own
/// arguments, which is exactly the second set of processes `setup()` builds
/// the window to avoid. This makes that fail in the test run instead.
#[cfg(test)]
mod browser_args_tests {
    use super::BrowserState;

    #[test]
    fn the_config_file_leaves_the_main_window_to_setup() {
        let config = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tauri.conf.json"),
        )
        .expect("read tauri.conf.json");
        let value: serde_json::Value =
            serde_json::from_str(&config).expect("parse tauri.conf.json");
        let window = &value["app"]["windows"][0];

        assert_eq!(
            window["create"].as_bool(),
            Some(false),
            "the main window must be built in setup(), with the profile's WebView2 folder and \
             the session's arguments; a config-created one lands in a folder of its own"
        );
        assert!(
            window.get("additionalBrowserArgs").is_none(),
            "arguments come from session_browser_args(), not the config file"
        );
    }

    /// The rule `commands::tabs`'s `on_navigation` enforces with this set.
    ///
    /// Pinned here because the closure itself needs a live `Webview` that no
    /// unit test can build, and because the bug this replaced was exactly a
    /// missed case: a first version of that handler allowed the app origin
    /// only on a webview's *first* navigation, which silently broke the Home
    /// button — `reset_tab_to_newtab` navigates an existing tab onto
    /// `newtab.html` in place, and nothing in the event distinguishes that
    /// from a page setting `location.href`.
    #[test]
    fn an_app_navigation_note_is_good_for_exactly_one_navigation() {
        let state = BrowserState::default();
        let take = |tab: &str| state.app_nav_permits.lock().remove(tab);

        assert!(!take("3"), "an unannounced navigation was permitted");

        state.app_nav_permits.lock().insert("3".into());
        assert!(take("3"), "the browser's own navigation was refused");

        assert!(!take("3"), "the note was reusable");

        state.app_nav_permits.lock().insert("3".into());
        assert!(!take("4"), "a note admitted a different tab");
        assert!(take("3"));
    }
}
