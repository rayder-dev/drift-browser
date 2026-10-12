use parking_lot::Mutex;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TabLayout {
    Horizontal,
    Vertical,
}

/// What the tab opened at launch shows.
///
/// `RestoreSession` is the one that isn't purely about that tab: it also
/// turns on the "reopen last session?" prompt, which is why
/// `restore_last_session_on_launch` is kept in lockstep with this in
/// `apply_patch` rather than being a second switch the user has to line up
/// with this one by hand.
#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum StartupMode {
    NewTab,
    Homepage,
    Pages,
    RestoreSession,
}

/// The narrowest a tab may be made (`Settings::min_tab_width`): the least
/// width in which the tab in front still shows its icon, its sound badge and
/// its close button without any of them touching. Mirrored by `MIN_TAB_WIDTH`
/// in src/lib/tabLayout.ts, which the Settings slider and the strip both use.
const MIN_TAB_WIDTH_FLOOR: f64 = 70.0;

/// When a tab shows its close button.
#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum TabCloseButton {
    Always,
    /// Only under the pointer (and on the active tab) — the original
    /// behaviour, kept as the default. Also what a saved "never" reads as: that
    /// option is gone (a tab with no way to close it from the tab itself was
    /// never what anyone needed), and a settings file that still names it must
    /// load rather than count as corrupt.
    #[serde(alias = "never")]
    Hover,
}

/// The outline of a tab in the horizontal strip.
#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "kebab-case")]
pub enum TabShape {
    /// Rounded top corners — the original look, kept as the default.
    #[default]
    Rounded,
    /// Slanted sides, each tab leaning into the next.
    Parallelogram,
    /// Fully rounded and lifted off the strip's edge, the tab in front
    /// outlined in the theme's accent.
    Capsule,
    /// Narrower at the top than the bottom, neighbours tucked under each
    /// other — the classic Chrome outline.
    Trapezoid,
    /// No outline at all: plain labels, the tab in front underlined.
    Underline,
    /// Small framed rectangles; the tab in front filled with the accent.
    Tiles,
    /// The tab in front flows into the toolbar below through curved
    /// shoulders.
    Ear,
    /// Compact pills only as wide as their title.
    Chips,
    /// Square, with the top right corner cut off and an accent edge.
    Notched,
    /// See-through, blurring what is behind it.
    Glass,
    /// An arched top edge, the tab in front joined to the toolbar.
    Wave,
}

/// Last window position and size, so a relaunch comes back where it was
/// rather than at the fixed size in tauri.conf.json.
#[derive(Clone, Copy, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WindowGeometry {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

/// A user-defined search engine, reachable by typing its keyword as the
/// first word in the address bar (`w rust` → Wikipedia) and selectable as
/// the default engine.
#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CustomEngine {
    /// First word typed in the address bar to route the rest of the line to
    /// this engine. Lowercased and whitespace-free — see `apply_patch`.
    pub keyword: String,
    pub label: String,
    /// `%s` is replaced with the URL-encoded query.
    pub url_template: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub tab_layout: TabLayout,
    /// Width, in logical pixels, of the vertical tab list itself (excludes
    /// the icon rail and floating gaps — see layout::sidebar_inset).
    pub sidebar_width: f64,
    pub previews_enabled: bool,
    /// Width, in logical pixels, of the expandable tab preview card —
    /// continuously adjustable (not a fixed small/medium/large tier) via the
    /// Settings slider, applying to every tab at once since it's one shared
    /// setting.
    pub preview_width: f64,
    pub auto_refresh_previews: bool,
    pub show_url_in_preview: bool,
    pub show_memory_usage: bool,
    pub show_audio_status: bool,
    pub preview_animation_speed_ms: u32,
    /// Global on/off switch for automatic tab suspension. Per-tab opt-outs
    /// (`TabActivity::suspension_disabled`) still apply even when this is on;
    /// this being off skips the idle sweep entirely regardless of them.
    pub suspend_inactive_tabs: bool,
    /// Minutes a tab must sit inactive (unfocused, no audio, no unsaved
    /// input) before the idle sweep suspends it. See
    /// `commands::suspension::run_idle_sweep`.
    pub suspend_after_minutes: u32,
    /// On by default, independent of `suspend_inactive_tabs`. When on, a
    /// separate sweep (`commands::suspension::run_memory_pressure_sweep`)
    /// suspends the least-recently-used background tabs whenever tab
    /// renderer processes together use more than half the machine's
    /// physical RAM — reacting to actual memory pressure rather than
    /// waiting out the idle timeout above, which is what keeps the browser
    /// usable on RAM-constrained hardware. Same exclusions as idle
    /// suspension (active/pinned/audio/unsaved-input/per-tab opt-out)
    /// still apply.
    pub suspend_under_memory_pressure: bool,
    /// Master switch for the per-tab CPU/RAM budgets — see
    /// `crate::throttle`. On by default: the budgets below are generous
    /// enough that an ordinary background tab never meets them, and the tab
    /// that does is the one making the machine unpleasant to use.
    pub tab_budget_enabled: bool,
    /// A background tab's share of the whole machine's CPU, in percent
    /// (normalised across all cores, same as the figure the preview card
    /// shows), before it starts being throttled.
    pub tab_cpu_budget_percent: u32,
    /// A background tab's working set, in MB, before the same. Ignored for
    /// tabs sharing a renderer with others, where the figure is the group's
    /// — see `throttle::policy`.
    pub tab_memory_budget_mb: u32,
    /// Per-site exceptions to the two figures above, most specific host
    /// winning. This is where "never throttle this one" and "always
    /// throttle that one" live.
    pub tab_budget_rules: Vec<crate::throttle::policy::BudgetRule>,
    /// If on, launch restores the auto-saved "last session" snapshot
    /// (`workspaces::session::SessionState`) instead of opening a single
    /// blank new tab. See `TabSystemContext.tsx`'s startup bootstrap.
    pub restore_last_session_on_launch: bool,
    /// Whether typing in the address bar may query the remote search-suggest
    /// endpoint (`commands::suggestions::fetch_search_suggestions`).
    ///
    /// This is the only thing in the browser that sends what the user is
    /// typing to a third party, and it previously did so unconditionally
    /// with no way to turn it off. Local history/bookmark suggestions are
    /// unaffected either way — those never leave the machine.
    pub search_suggestions_enabled: bool,
    /// On by default. Whether the startup "you usually open these" prompt
    /// (see `lib/habitMemory.ts` on the frontend — entirely a client-side
    /// aggregation over `HistoryEntry.visitedAt`, nothing new stored here)
    /// is allowed to appear at all. Off disables the mining pass itself, not
    /// just the prompt, since some users won't want their history queried
    /// for this purpose regardless of whether anything gets shown.
    pub habit_suggestions_enabled: bool,
    /// Forces a dark appearance on web pages that don't already have their
    /// own dark theme — see `crate::dark_mode`. A basic CSS-filter approach
    /// (not per-site smart recoloring), and it only applies on pages whose
    /// own background isn't already dark.
    pub force_dark_web_content: bool,
    /// User-remapped keyboard shortcuts — action id (see
    /// `crate::shortcuts::DEFAULT_SHORTCUTS`) to combo string. Only
    /// contains entries that actually differ from the default; an action
    /// absent here just uses its default combo. The first non-primitive
    /// settings field in this file — see `apply_patch`'s arm for why it
    /// validates rather than storing whatever the frontend sends.
    pub custom_shortcuts: HashMap<String, String>,
    /// Where the toolbar's Home button and (if `restore_last_session_on_launch`
    /// is off) a fresh startup tab navigate to. `NEW_TAB_URL`
    /// ("browser://newtab") by default, same sentinel `commands::tabs`
    /// already treats specially — any other value is a normal URL.
    pub homepage: String,
    /// Which search engine unresolved address-bar/new-tab-page input is sent
    /// to: `"google"` | `"duckduckgo"` | `"bing"` | `"custom"`. The actual
    /// URL templates live in the frontend (`src/lib/searchEngine.ts`) since
    /// that's the only place this is used — Rust just stores the choice.
    pub search_engine: String,
    /// URL template used when `search_engine == "custom"`. Must contain
    /// `%s`, replaced with the URL-encoded query.
    pub custom_search_url: String,
    /// On by default: it costs nothing in privacy (see below) and backs up
    /// SmartScreen with lists that include hosts too new for reputation to
    /// have caught. When on, top-level navigations are checked
    /// against `security::ThreatList` — a locally cached list of known
    /// phishing/malware domains, downloaded on first enable and reused from
    /// cache after that (same shape as the adblock filter lists) — and
    /// blocked with an interstitial warning on a match. Nothing about the
    /// pages you visit is sent anywhere for this: every check happens
    /// on-device against already-downloaded data. See `security::mod` and
    /// `adblock::webview_filter`'s document-request handling.
    pub phishing_protection_enabled: bool,
    /// On by default. Strips the `Cookie` header from cross-site subresource
    /// requests (a request whose host differs from the top-level page's
    /// host) — see `adblock::webview_filter`. This stops a stored
    /// third-party cookie from being *sent* on cross-site requests, which is
    /// what makes it useless for cross-site tracking; WebView2 exposes no
    /// API to stop a third party from *setting* a cookie in the first place
    /// (only domain+name-based deletion, not a same-site/cross-site flag),
    /// so that half is out of reach here.
    pub block_third_party_cookies: bool,
    /// On by default. Truncates the `Referer` header to just the origin
    /// (scheme + host, no path/query) on cross-site subresource requests,
    /// matching the `strict-origin-when-cross-origin` default modern
    /// browsers ship — full removal was considered but breaks more sites
    /// (some still branch on *having* a referrer, just not the full path)
    /// for little extra privacy benefit over origin-only.
    pub referrer_protection_enabled: bool,
    /// Top-level hostnames exempted from `referrer_protection_enabled` —
    /// the full referrer (not just origin) is sent for cross-site requests
    /// made *from* one of these sites.
    pub referrer_protection_allowlist: Vec<String>,
    /// Off by default (opt-in) — unlike the two toggles above, this can
    /// break a plain-HTTP intranet site or legacy service outright, so it
    /// doesn't default on the way Chrome/Firefox's own HTTPS-Only Mode
    /// doesn't either. When on, every `http://` request (document or
    /// subresource) is redirected to `https://` before it's sent — see
    /// `adblock::webview_filter`. There's no automatic "upgrade failed, ask
    /// to fall back" flow (that needs watching a *separate* navigation-
    /// failure event this doesn't currently hook into); the escape hatch is
    /// `https_only_allowlist` below, set ahead of time.
    pub https_only_mode: bool,
    /// Hostnames exempted from `https_only_mode` — these still load over
    /// plain HTTP even when the mode is on.
    pub https_only_allowlist: Vec<String>,
    /// Off by default (opt-in), for the same reason as `https_only_mode`
    /// above: it can break something outright rather than merely making it
    /// slower. When on, `typ host` ICE candidates — the machine's addresses
    /// on its own LAN — are stripped from everything a page can read, so a
    /// site cannot learn the local network's topology or fingerprint the
    /// machine by an address that survives clearing cookies. Calls still
    /// connect over STUN/TURN; what is lost is the direct route between two
    /// peers on the same LAN. See `crate::webrtc` for what is patched and
    /// why all three exits have to be, and note that this is unrelated to
    /// the camera/microphone prompt in `permissions::native` — a page needs
    /// no permission at all to open a peer connection.
    pub webrtc_ip_protection: bool,
    /// Off by default (opt-in). When on, the cookie/consent-notice filter
    /// lists are fetched and added to the engine, and `adblock::cookie_banners`
    /// is injected to undo the scroll locks the removed dialogs leave behind.
    ///
    /// Opt-in rather than on, and deliberately: nothing here consents to
    /// anything on the user's behalf — the dialog is removed from view and
    /// the site is left at whatever its default is. See
    /// `filter_lists::ANNOYANCE_LIST_URLS`.
    pub block_cookie_banners: bool,
    /// Off by default (opt-in). Perturbs the values sites use to recognise
    /// this machine by its hardware — canvas pixels, audio samples, the GPU
    /// model, the core count — see `crate::fingerprint` for why noise rather
    /// than constants, and what is deliberately left alone.
    ///
    /// Opt-in because the perturbation, while invisible, is real: code that
    /// compares canvas pixels exactly, or that depends on the true core
    /// count to size a worker pool, will see different answers.
    pub fingerprint_protection: bool,
    /// Tells every site, with the `Sec-GPC: 1` header and
    /// `navigator.globalPrivacyControl`, not to sell or share what it learns
    /// about this browser. Honoured by law in California and elsewhere; a site
    /// that ignores it is no worse off than before. See `crate::privacy`.
    pub send_gpc: bool,
    /// The older `DNT: 1` header and `navigator.doNotTrack`. Few sites still
    /// read it, and it adds one more bit to what distinguishes this browser
    /// from others, so it is off unless asked for.
    pub send_dnt: bool,
    /// Removes `utm_*`, `fbclid`, `gclid` and the like from an address before
    /// the page is opened – see `crate::privacy::strip_tracking_params`.
    pub strip_tracking_params: bool,
    /// How hard the engine's own tracking prevention works: "off", "basic",
    /// "balanced" or "strict". It blocks known trackers' access to storage
    /// and, in the stricter levels, the requests themselves.
    pub tracking_prevention: String,
    /// Rounds the position a page is given to roughly a city, after the
    /// permission to know it has been granted – see `crate::privacy`.
    pub approximate_location: bool,
    /// Warns on an ordinary (http) page before a password is typed into it.
    pub warn_insecure_forms: bool,
    /// Warns before opening an address whose letters imitate another script's
    /// (a Cyrillic "а" among Latin letters), the classic way to fake a site.
    pub warn_lookalike_domains: bool,
    /// Marks downloads that are programs, double-extension files or came over
    /// plain http, in the downloads list.
    pub warn_risky_downloads: bool,
    /// History older than this many days is deleted, at launch and every few
    /// hours after. 0 keeps it for good.
    pub history_retention_days: u32,
    /// Off by default, and asked for separately from everything else about
    /// history. When on, the first few thousand characters of each page's
    /// visible text are kept so history can be searched by what a page
    /// *said*, not just what it was called — see `crate::page_index`, which
    /// explains why this is a different promise from storing a URL and why
    /// incognito tabs are excluded regardless.
    pub index_page_text: bool,
    /// Whether `force_dark_web_content` is driven by hand or by the clock.
    ///
    /// The browser's *own* interface has followed the time of day since
    /// `theme.ts::resolveAutoTheme` was written; page content never did, so
    /// the window went dark in the evening and the pages in it stayed white.
    /// This closes that gap by reusing the very same resolution rather than
    /// inventing a second schedule that could disagree with the first.
    ///
    /// The effective on/off state stays in `force_dark_web_content`, and the
    /// chrome writes it as the resolved theme changes — so everything
    /// downstream (tab creation, the live push in
    /// `commands::settings::update_settings`) keeps reading one boolean and
    /// needed no changes at all.
    pub force_dark_follows_theme: bool,
    /// A user-agent string to send to particular sites, keyed by hostname
    /// (matching that host and its subdomains).
    ///
    /// The escape hatch for sites that refuse to work in anything they don't
    /// recognise — the reason every browser ends up needing one. Applied as
    /// a header rewrite in `adblock::webview_filter`, not through the
    /// per-webview `SetUserAgent` that `user_agent::install` uses, so it is
    /// scoped to the requests it belongs to rather than leaking into the
    /// next site the tab visits.
    pub site_user_agents: HashMap<String, String>,
    /// Smallest text size, in pixels, any page is allowed to render. 0 — the
    /// default — leaves pages entirely alone.
    ///
    /// Applied through the engine at webview creation (see
    /// `state::browser_state::browser_args_for`), so a change takes effect
    /// for tabs opened after it.
    pub minimum_font_size: u32,
    /// Off by default. When on, bookmarks, bookmark folders and history are
    /// merged with every other device publishing into `sync_folder` — see
    /// `crate::sync`.
    pub sync_enabled: bool,
    /// The directory synced through: a device writes one file of its own
    /// under `<folder>/drift-sync/v1/` and reads the others. Usually a
    /// folder some cloud client is already replicating. Empty means unset,
    /// and sync does nothing however `sync_enabled` is set.
    pub sync_folder: String,
    /// Optional, and empty by default. Set, every device file is sealed with
    /// the `backup::crypto` construction, so a cloud provider holds only
    /// ciphertext; every device has to be given the same one. Empty writes
    /// plain JSON, which is the right choice for a share between one
    /// person's own machines and the wrong one for a public cloud drive.
    pub sync_passphrase: String,
    /// How often a sync runs while the app is open. Not per change: the
    /// transport is a replicated folder, and rewriting a file on every star
    /// click would generate constant upload traffic to no end.
    pub sync_interval_minutes: u32,
    /// Off by default (opt-in — silently wiping history/cookies on every
    /// close would be a startling change of behavior). When on, the *next*
    /// launch (not this session's shutdown — see the doc comment on
    /// `security::run_startup_cleanup_if_needed` for why it runs then
    /// instead) deletes cookies and history for every host that was visited
    /// last session, except those in `clear_data_whitelist`, plus clears the
    /// disk/cache-storage cache globally (WebView2 has no per-domain cache
    /// API, so the whitelist can't protect a site's cache the way it
    /// protects cookies/history).
    pub clear_data_on_exit: bool,
    /// Hostnames exempted from `clear_data_on_exit`'s cookie/history sweep.
    pub clear_data_whitelist: Vec<String>,
    /// Language pages are translated into, as an ISO 639-1 code.
    ///
    /// One target rather than a chosen direction: the source is detected from
    /// the page, so the only thing a person actually decides is what language
    /// they read in. The models are one-directional, but that is a fact about
    /// the files, not something the interface should make anyone think about.
    #[serde(default = "default_translation_target")]
    pub translation_target_lang: String,
    /// Language of the browser's own interface: `"auto"` (follow the
    /// system), `"en"` or `"ru"`. Resolved by `resolved_ui_language` for
    /// the pages Rust renders itself, and by `src/i18n` for everything else.
    #[serde(default = "default_ui_language")]
    pub ui_language: String,
    /// Source languages translated automatically, without a click.
    ///
    /// Empty by default: translating a page nobody asked to have translated is
    /// the kind of helpfulness that becomes an annoyance the first time it is
    /// wrong about the language. Opt in per language, the way Firefox and
    /// Chrome do.
    #[serde(default)]
    pub translation_auto_languages: Vec<String>,
    /// Sites never translated automatically, whatever their language --
    /// "never translate this site" in the translate menu.
    #[serde(default)]
    pub translation_never_sites: Vec<String>,
    /// Master switch for ad/tracker blocking. On by default.
    ///
    /// Distinct from emptying the allowlist or from `adblock_allowlist`:
    /// there was previously no way to turn blocking off at all, which made
    /// "is the blocker causing this?" impossible to answer without editing
    /// the allowlist site by site. Checked alongside the allowlist in
    /// `adblock::webview_filter` and `commands::tabs`, and it suppresses the
    /// heuristic in-page scripts too — see `adblock::cosmetic::disable_script`.
    #[serde(default = "default_true")]
    pub adblock_enabled: bool,
    /// Top-level hostnames where ad/tracker blocking is skipped entirely —
    /// the "Allow ads on this site" per-site toggle (see
    /// `SitePermissionsPanel`). Checked in `adblock::webview_filter` before
    /// every request reaches `AdblockEngine::check_request`.
    pub adblock_allowlist: Vec<String>,
    /// Off by default (opt-in — it can visibly break pages). Data-saver mode:
    /// every request gets a `Save-Data: on` header (which many sites/CDNs —
    /// Google, YouTube, Cloudflare-backed ones — honor by serving lighter
    /// responses on their own), and every image request is blocked outright.
    /// There is deliberately no size threshold ("block images over 200KB"):
    /// WebView2's `WebResourceRequested` fires before the response exists, so
    /// telling a heavy image from a light one at that point would mean
    /// fetching it ourselves first to check — the exact local-proxy shape
    /// `adblock::webview_filter`'s own doc comment already flags as having
    /// reliably hung WebView2 startup here before. All-or-nothing images is
    /// the version of this that's actually safe to ship. See
    /// `adblock::webview_filter::install`.
    pub turbo_mode: bool,

    /// Where finished downloads are written. Empty means the OS "Downloads"
    /// folder, which is also the fallback whenever the configured directory
    /// has since been deleted or renamed — see `downloads::native`.
    pub download_dir: String,
    /// Ask for a location for every download instead of writing straight to
    /// `download_dir`.
    pub ask_where_to_save: bool,
    /// Open a download in its default application the moment it finishes.
    pub open_download_when_done: bool,

    /// What the launch tab shows. Kept in sync with
    /// `restore_last_session_on_launch` by `apply_patch`.
    pub startup_mode: StartupMode,
    /// Opened at launch when `startup_mode` is `Pages`, one tab each.
    pub startup_pages: Vec<String>,

    /// Insert a new tab directly after the current one rather than at the
    /// end of the strip.
    pub open_new_tab_next_to_current: bool,
    /// Switch to a tab opened from a link/context menu instead of leaving it
    /// in the background.
    pub focus_tab_opened_from_link: bool,
    /// Switch to a tab opened with Ctrl+T or the strip's `+` button.
    ///
    /// On, because pressing `+` is not "make me a tab for later", it is "give
    /// me somewhere to type now" — the gesture and the address bar that
    /// follows it are one motion, and a `+` that quietly added a row further
    /// down the strip left the cursor nowhere.
    ///
    /// That is the opposite of a tab opened *from a page*, which interrupts
    /// something already being read and so stays behind it — see
    /// `focus_tab_opened_from_link`, which is off for exactly that reason.
    /// The distinction is who asked: the `+` was pressed to go somewhere, a
    /// link was opened to keep something for afterwards.
    pub focus_new_blank_tab: bool,
    /// Stop pages starting *audible* media before the page has been touched.
    ///
    /// Muted video is deliberately exempt — see `crate::autoplay` for why
    /// blocking it breaks pages without fixing the complaint. A site can be
    /// exempted outright from Site permissions, which is the same mechanism
    /// camera and microphone use.
    pub block_autoplay: bool,
    /// Ctrl+Tab walks tabs in most-recently-used order rather than left to
    /// right along the strip.
    pub ctrl_tab_recent_order: bool,

    /// Zoom factor applied to a page with no remembered per-site level.
    pub default_zoom: f64,
    /// Remember the zoom level per site and reapply it on the next visit.
    pub remember_zoom_per_site: bool,
    /// Remembered zoom levels, keyed by origin (`https://example.com`).
    /// Lives here rather than in its own file so it rides the same atomic
    /// save and the same `settings-changed` broadcast as everything else.
    pub site_zoom: HashMap<String, f64>,

    /// User-defined engines, usable by keyword and selectable as the
    /// default (`search_engine` then holds the engine's keyword).
    pub custom_engines: Vec<CustomEngine>,

    /// Show the bookmarks bar under the toolbar. Feeds `layout_metrics`,
    /// since hiding it changes how much of the window is browser chrome.
    pub show_bookmarks_bar: bool,
    /// Tighter chrome: shorter toolbar and tab strip. Also feeds
    /// `layout_metrics` for the same reason.
    pub compact_ui: bool,
    /// The window shrinks into its taskbar button when minimised and grows out
    /// of it when brought back (see `genie`). Windows only.
    pub genie_effect: bool,
    /// The best score in the game on the "no connection" page. Kept here
    /// because that page is a document of its own with no storage of its own
    /// (it is refused one): it reports a new best to the browser and has it
    /// written into the page the next time it is shown. See `error_page`.
    pub offline_game_best: u32,
    /// Sound in that game; off until the person turns it on there.
    pub offline_game_sound: bool,

    /// Reopen the window at the size and position it was last closed at.
    pub restore_window_geometry: bool,
    /// Where it was last closed. Written on close, read on launch.
    pub window_geometry: Option<WindowGeometry>,
    /// Ask for confirmation before closing a window holding more than one
    /// tab — the one click that can lose a whole session.
    pub warn_closing_multiple_tabs: bool,
    /// Restore the previous session immediately instead of offering it.
    /// Only meaningful while `startup_mode` is `RestoreSession`.
    pub restore_session_without_asking: bool,

    /// Show the whole URL rather than emphasising the domain.
    pub show_full_url: bool,
    /// Select the entire address on click, as every other browser does.
    pub select_url_on_click: bool,
    /// Engine for incognito tabs. Empty means the same as everywhere else.
    pub incognito_search_engine: String,

    pub show_home_button: bool,
    pub show_downloads_button: bool,
    /// Whether the built-in stash buttons were shown. The built-in feature is
    /// gone (it is a plugin now); the value is only kept so that the plugin
    /// can read it once, through `plugin_legacy_stashes`, and keep someone's
    /// choice to have the buttons off. Nothing sets it any more.
    pub show_stash_buttons: bool,
    pub tab_close_button: TabCloseButton,
    pub tab_shape: TabShape,
    /// Narrowest a tab may be squeezed before the strip starts scrolling.
    pub min_tab_width: f64,
    /// Middle-clicking a tab closes it.
    pub middle_click_closes_tab: bool,
    /// Closing the last tab closes the window (what every browser does)
    /// rather than leaving an empty one behind.
    pub close_window_on_last_tab: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            tab_layout: TabLayout::Horizontal,
            sidebar_width: 160.0,
            previews_enabled: true,
            preview_width: 300.0,
            auto_refresh_previews: true,
            show_url_in_preview: true,
            show_memory_usage: true,
            show_audio_status: true,
            preview_animation_speed_ms: 400,
            suspend_inactive_tabs: false,
            suspend_after_minutes: 15,
            suspend_under_memory_pressure: true,
            tab_budget_enabled: false,
            tab_cpu_budget_percent: 25,
            tab_memory_budget_mb: 700,
            tab_budget_rules: Vec::new(),
            restore_last_session_on_launch: true,
            search_suggestions_enabled: true,
            habit_suggestions_enabled: false,
            force_dark_web_content: true,
            custom_shortcuts: HashMap::new(),
            homepage: "browser://newtab".to_string(),
            search_engine: "google".to_string(),
            custom_search_url: String::new(),
            phishing_protection_enabled: true,
            block_third_party_cookies: true,
            referrer_protection_enabled: true,
            referrer_protection_allowlist: Vec::new(),
            https_only_mode: false,
            https_only_allowlist: Vec::new(),
            webrtc_ip_protection: false,
            block_cookie_banners: false,
            fingerprint_protection: true,
            send_gpc: true,
            send_dnt: false,
            strip_tracking_params: true,
            tracking_prevention: "balanced".to_string(),
            approximate_location: false,
            warn_insecure_forms: true,
            warn_lookalike_domains: true,
            warn_risky_downloads: true,
            history_retention_days: 0,
            index_page_text: false,
            force_dark_follows_theme: false,
            site_user_agents: HashMap::new(),
            minimum_font_size: 0,
            sync_enabled: false,
            sync_folder: String::new(),
            sync_passphrase: String::new(),
            sync_interval_minutes: 15,
            clear_data_on_exit: false,
            clear_data_whitelist: Vec::new(),
            translation_target_lang: default_translation_target(),
            ui_language: default_ui_language(),
            translation_auto_languages: Vec::new(),
            translation_never_sites: Vec::new(),
            adblock_enabled: true,
            adblock_allowlist: Vec::new(),
            turbo_mode: false,
            download_dir: String::new(),
            ask_where_to_save: false,
            open_download_when_done: false,
            startup_mode: StartupMode::RestoreSession,
            startup_pages: Vec::new(),
            open_new_tab_next_to_current: true,
            focus_tab_opened_from_link: true,
            focus_new_blank_tab: true,
            block_autoplay: false,
            ctrl_tab_recent_order: true,
            default_zoom: 1.0,
            remember_zoom_per_site: false,
            site_zoom: HashMap::new(),
            custom_engines: Vec::new(),
            show_bookmarks_bar: true,
            compact_ui: false,
            genie_effect: true,
            offline_game_best: 0,
            offline_game_sound: false,
            restore_window_geometry: true,
            window_geometry: None,
            warn_closing_multiple_tabs: true,
            restore_session_without_asking: false,
            show_full_url: true,
            select_url_on_click: true,
            incognito_search_engine: String::new(),
            show_home_button: true,
            show_downloads_button: true,
            show_stash_buttons: true,
            tab_close_button: TabCloseButton::Always,
            tab_shape: TabShape::Rounded,
            min_tab_width: 200.0,
            middle_click_closes_tab: true,
            close_window_on_last_tab: true,
        }
    }
}

/// Partial update DTO for `update_settings` — every field optional so the
/// frontend can send just the fields the user actually changed.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsPatch {
    pub tab_layout: Option<TabLayout>,
    pub sidebar_width: Option<f64>,
    pub previews_enabled: Option<bool>,
    pub preview_width: Option<f64>,
    pub auto_refresh_previews: Option<bool>,
    pub show_url_in_preview: Option<bool>,
    pub show_memory_usage: Option<bool>,
    pub show_audio_status: Option<bool>,
    pub preview_animation_speed_ms: Option<u32>,
    pub suspend_inactive_tabs: Option<bool>,
    pub suspend_after_minutes: Option<u32>,
    pub suspend_under_memory_pressure: Option<bool>,
    pub tab_budget_enabled: Option<bool>,
    pub tab_cpu_budget_percent: Option<u32>,
    pub tab_memory_budget_mb: Option<u32>,
    /// Whole-list replacement, like every other collection here — the
    /// frontend sends the rules it wants to exist, not a delta.
    pub tab_budget_rules: Option<Vec<crate::throttle::policy::BudgetRule>>,
    pub restore_last_session_on_launch: Option<bool>,
    pub search_suggestions_enabled: Option<bool>,
    pub habit_suggestions_enabled: Option<bool>,
    pub force_dark_web_content: Option<bool>,
    /// Whole-map replacement (not merged) — the frontend always sends its
    /// complete resolved override set, same as every other "set the value"
    /// field here; there's no per-key patch semantics to preserve.
    pub custom_shortcuts: Option<HashMap<String, String>>,
    pub homepage: Option<String>,
    pub search_engine: Option<String>,
    pub custom_search_url: Option<String>,
    pub phishing_protection_enabled: Option<bool>,
    pub block_third_party_cookies: Option<bool>,
    pub referrer_protection_enabled: Option<bool>,
    pub referrer_protection_allowlist: Option<Vec<String>>,
    pub https_only_mode: Option<bool>,
    pub https_only_allowlist: Option<Vec<String>>,
    pub webrtc_ip_protection: Option<bool>,
    pub block_cookie_banners: Option<bool>,
    pub fingerprint_protection: Option<bool>,
    pub send_gpc: Option<bool>,
    pub send_dnt: Option<bool>,
    pub strip_tracking_params: Option<bool>,
    pub tracking_prevention: Option<String>,
    pub approximate_location: Option<bool>,
    pub warn_insecure_forms: Option<bool>,
    pub warn_lookalike_domains: Option<bool>,
    pub warn_risky_downloads: Option<bool>,
    pub history_retention_days: Option<u32>,
    pub index_page_text: Option<bool>,
    pub force_dark_follows_theme: Option<bool>,
    pub site_user_agents: Option<HashMap<String, String>>,
    pub minimum_font_size: Option<u32>,
    pub sync_enabled: Option<bool>,
    pub sync_folder: Option<String>,
    pub sync_passphrase: Option<String>,
    pub sync_interval_minutes: Option<u32>,
    pub clear_data_on_exit: Option<bool>,
    pub clear_data_whitelist: Option<Vec<String>>,
    pub translation_target_lang: Option<String>,
    pub ui_language: Option<String>,
    pub translation_auto_languages: Option<Vec<String>>,
    pub translation_never_sites: Option<Vec<String>>,
    pub adblock_enabled: Option<bool>,
    pub adblock_allowlist: Option<Vec<String>>,
    pub turbo_mode: Option<bool>,
    pub download_dir: Option<String>,
    pub ask_where_to_save: Option<bool>,
    pub open_download_when_done: Option<bool>,
    pub startup_mode: Option<StartupMode>,
    pub startup_pages: Option<Vec<String>>,
    pub open_new_tab_next_to_current: Option<bool>,
    pub focus_tab_opened_from_link: Option<bool>,
    pub focus_new_blank_tab: Option<bool>,
    pub block_autoplay: Option<bool>,
    pub ctrl_tab_recent_order: Option<bool>,
    pub default_zoom: Option<f64>,
    pub remember_zoom_per_site: Option<bool>,
    pub site_zoom: Option<HashMap<String, f64>>,
    pub custom_engines: Option<Vec<CustomEngine>>,
    pub show_bookmarks_bar: Option<bool>,
    pub compact_ui: Option<bool>,
    pub genie_effect: Option<bool>,
    pub restore_window_geometry: Option<bool>,
    pub window_geometry: Option<WindowGeometry>,
    pub warn_closing_multiple_tabs: Option<bool>,
    pub restore_session_without_asking: Option<bool>,
    pub show_full_url: Option<bool>,
    pub select_url_on_click: Option<bool>,
    pub incognito_search_engine: Option<String>,
    pub show_home_button: Option<bool>,
    pub show_downloads_button: Option<bool>,
    pub tab_close_button: Option<TabCloseButton>,
    pub tab_shape: Option<TabShape>,
    pub min_tab_width: Option<f64>,
    pub middle_click_closes_tab: Option<bool>,
    pub close_window_on_last_tab: Option<bool>,
}

impl Settings {
    /// Holds a settings file read from disk to the limits `apply_patch`
    /// enforces on every change made in the browser.
    ///
    /// Those limits were only ever applied to patches, so a file that had not
    /// come through one — edited by hand, restored from a backup, written by
    /// an older build — went straight into use: `suspendAfterMinutes: 0`
    /// suspended every background tab on each sweep, a zero sidebar width
    /// drew no sidebar, and a Ctrl+digit shortcut that `is_reserved_combo`
    /// says is "dropped on the way in" was not dropped at all.
    ///
    /// Only the numeric limits and the shortcut filter, through
    /// `apply_patch` itself so the two can never disagree. The rest of it is
    /// not run here: some fields there derive others (`startupMode` sets
    /// `restoreLastSessionOnLaunch`), which would rewrite a valid file.
    fn sanitize_loaded(&mut self) {
        let fields = serde_json::json!({
            "sidebarWidth": self.sidebar_width,
            "previewWidth": self.preview_width,
            "previewAnimationSpeedMs": self.preview_animation_speed_ms,
            "suspendAfterMinutes": self.suspend_after_minutes,
            "tabCpuBudgetPercent": self.tab_cpu_budget_percent,
            "tabMemoryBudgetMb": self.tab_memory_budget_mb,
            "tabBudgetRules": self.tab_budget_rules,
            "customShortcuts": self.custom_shortcuts,
            "minimumFontSize": self.minimum_font_size,
            "syncIntervalMinutes": self.sync_interval_minutes,
            "defaultZoom": self.default_zoom,
            "siteZoom": self.site_zoom,
            "minTabWidth": self.min_tab_width,
        });
        match serde_json::from_value::<SettingsPatch>(fields) {
            Ok(patch) => self.apply_patch(patch),
            Err(e) => log::warn!("could not check the loaded settings against their limits: {e}"),
        }
    }

    pub fn apply_patch(&mut self, patch: SettingsPatch) {
        if let Some(v) = patch.tab_layout {
            self.tab_layout = v;
        }
        if let Some(v) = patch.sidebar_width {
            self.sidebar_width = clamp_finite(v, 160.0, 140.0, 480.0);
        }
        if let Some(v) = patch.previews_enabled {
            self.previews_enabled = v;
        }
        if let Some(v) = patch.preview_width {
            self.preview_width = clamp_finite(v, 300.0, 160.0, 420.0);
        }
        if let Some(v) = patch.auto_refresh_previews {
            self.auto_refresh_previews = v;
        }
        if let Some(v) = patch.show_url_in_preview {
            self.show_url_in_preview = v;
        }
        if let Some(v) = patch.show_memory_usage {
            self.show_memory_usage = v;
        }
        if let Some(v) = patch.show_audio_status {
            self.show_audio_status = v;
        }
        if let Some(v) = patch.preview_animation_speed_ms {
            self.preview_animation_speed_ms = v.clamp(0, 2000);
        }
        if let Some(v) = patch.suspend_inactive_tabs {
            self.suspend_inactive_tabs = v;
        }
        if let Some(v) = patch.suspend_after_minutes {
            self.suspend_after_minutes = v.clamp(1, 720);
        }
        if let Some(v) = patch.suspend_under_memory_pressure {
            self.suspend_under_memory_pressure = v;
        }
        if let Some(v) = patch.tab_budget_enabled {
            self.tab_budget_enabled = v;
        }
        if let Some(v) = patch.tab_cpu_budget_percent {
            self.tab_cpu_budget_percent = v.clamp(5, 100);
        }
        if let Some(v) = patch.tab_memory_budget_mb {
            self.tab_memory_budget_mb = v.clamp(100, 8000);
        }
        if let Some(v) = patch.tab_budget_rules {
            self.tab_budget_rules = v
                .into_iter()
                .map(|mut rule| {
                    rule.host = crate::url_policy::normalize_host(&rule.host);
                    rule.cpu_percent = rule.cpu_percent.map(|c| c.clamp(5, 100));
                    rule.memory_mb = rule.memory_mb.map(|m| m.clamp(100, 8000));
                    rule
                })
                .filter(|rule| !rule.host.is_empty())
                .collect();
        }
        if let Some(v) = patch.restore_last_session_on_launch {
            self.restore_last_session_on_launch = v;
        }
        if let Some(v) = patch.search_suggestions_enabled {
            self.search_suggestions_enabled = v;
        }
        if let Some(v) = patch.habit_suggestions_enabled {
            self.habit_suggestions_enabled = v;
        }
        if let Some(v) = patch.force_dark_web_content {
            self.force_dark_web_content = v;
        }
        if let Some(v) = patch.custom_shortcuts {
            self.custom_shortcuts = v
                .into_iter()
                .filter(|(action, combo)| {
                    crate::shortcuts::is_known_action(action)
                        && crate::shortcuts::parse_combo(combo).is_some()
                        && !crate::shortcuts::is_reserved_combo(combo)
                })
                .collect();
        }
        if let Some(v) = patch.homepage {
            let trimmed = v.trim();
            self.homepage = if trimmed.is_empty() {
                "browser://newtab".to_string()
            } else {
                trimmed.to_string()
            };
        }
        if let Some(v) = patch.custom_engines {
            self.custom_engines = normalize_engines(v);
        }
        if let Some(v) = patch.search_engine {
            let known_custom = self.custom_engines.iter().any(|e| e.keyword == v);
            self.search_engine = if ["google", "duckduckgo", "bing", "yandex", "custom"].contains(&v.as_str())
                || known_custom
            {
                v
            } else {
                "google".to_string()
            };
        }
        if let Some(v) = patch.custom_search_url {
            self.custom_search_url = v.trim().to_string();
        }
        if let Some(v) = patch.phishing_protection_enabled {
            self.phishing_protection_enabled = v;
        }
        if let Some(v) = patch.block_third_party_cookies {
            self.block_third_party_cookies = v;
        }
        if let Some(v) = patch.referrer_protection_enabled {
            self.referrer_protection_enabled = v;
        }
        if let Some(v) = patch.referrer_protection_allowlist {
            self.referrer_protection_allowlist = normalize_host_list(v);
        }
        if let Some(v) = patch.https_only_mode {
            self.https_only_mode = v;
        }
        if let Some(v) = patch.https_only_allowlist {
            self.https_only_allowlist = normalize_host_list(v);
        }
        if let Some(v) = patch.webrtc_ip_protection {
            self.webrtc_ip_protection = v;
        }
        if let Some(v) = patch.block_cookie_banners {
            self.block_cookie_banners = v;
        }
        if let Some(v) = patch.fingerprint_protection {
            self.fingerprint_protection = v;
        }
        if let Some(v) = patch.send_gpc {
            self.send_gpc = v;
        }
        if let Some(v) = patch.send_dnt {
            self.send_dnt = v;
        }
        if let Some(v) = patch.strip_tracking_params {
            self.strip_tracking_params = v;
        }
        if let Some(v) = patch.tracking_prevention {
            self.tracking_prevention = match v.as_str() {
                "off" | "basic" | "balanced" | "strict" => v,
                _ => "balanced".to_string(),
            };
        }
        if let Some(v) = patch.approximate_location {
            self.approximate_location = v;
        }
        if let Some(v) = patch.warn_insecure_forms {
            self.warn_insecure_forms = v;
        }
        if let Some(v) = patch.warn_lookalike_domains {
            self.warn_lookalike_domains = v;
        }
        if let Some(v) = patch.warn_risky_downloads {
            self.warn_risky_downloads = v;
        }
        if let Some(v) = patch.history_retention_days {
            self.history_retention_days = v.min(3650);
        }
        if let Some(v) = patch.index_page_text {
            self.index_page_text = v;
        }
        if let Some(v) = patch.force_dark_follows_theme {
            self.force_dark_follows_theme = v;
        }
        if let Some(v) = patch.minimum_font_size {
            self.minimum_font_size = if v == 0 { 0 } else { v.clamp(1, 30) };
        }
        if let Some(v) = patch.site_user_agents {
            self.site_user_agents = v
                .into_iter()
                .filter(|(host, ua)| !host.trim().is_empty() && !ua.trim().is_empty())
                .map(|(host, ua)| {
                    (
                        crate::url_policy::normalize_host(&host),
                        ua.trim().to_string(),
                    )
                })
                .collect();
        }
        if let Some(v) = patch.sync_enabled {
            self.sync_enabled = v;
        }
        if let Some(v) = patch.sync_folder {
            self.sync_folder = v;
        }
        if let Some(v) = patch.sync_passphrase {
            self.sync_passphrase = v;
        }
        if let Some(v) = patch.sync_interval_minutes {
            self.sync_interval_minutes = v.max(1);
        }
        if let Some(v) = patch.clear_data_on_exit {
            self.clear_data_on_exit = v;
        }
        if let Some(v) = patch.clear_data_whitelist {
            self.clear_data_whitelist = normalize_host_list(v);
        }
        if let Some(v) = patch.translation_never_sites {
            self.translation_never_sites = normalize_host_list(v);
        }
        if let Some(v) = patch.translation_auto_languages {
            self.translation_auto_languages = v
                .into_iter()
                .map(|l| l.trim().to_ascii_lowercase())
                .filter(|l| l.len() == 2 && l.chars().all(|c| c.is_ascii_alphabetic()))
                .collect();
        }
        if let Some(v) = patch.ui_language {
            if UI_LANGUAGES.contains(&v.as_str()) {
                self.ui_language = v;
            }
        }
        if let Some(v) = patch.translation_target_lang {
            let v = v.trim().to_ascii_lowercase();
            if v.len() == 2 && v.chars().all(|c| c.is_ascii_alphabetic()) {
                self.translation_target_lang = v;
            }
        }
        if let Some(v) = patch.adblock_enabled {
            self.adblock_enabled = v;
        }
        if let Some(v) = patch.adblock_allowlist {
            self.adblock_allowlist = normalize_host_list(v);
        }
        if let Some(v) = patch.turbo_mode {
            self.turbo_mode = v;
        }
        if let Some(v) = patch.download_dir {
            self.download_dir = v.trim().to_string();
        }
        if let Some(v) = patch.ask_where_to_save {
            self.ask_where_to_save = v;
        }
        if let Some(v) = patch.open_download_when_done {
            self.open_download_when_done = v;
        }
        if let Some(v) = patch.startup_mode {
            self.startup_mode = v;
            self.restore_last_session_on_launch = v == StartupMode::RestoreSession;
        }
        if let Some(v) = patch.startup_pages {
            self.startup_pages = v
                .into_iter()
                .map(|p| p.trim().to_string())
                .filter(|p| !p.is_empty())
                .collect();
        }
        if let Some(v) = patch.open_new_tab_next_to_current {
            self.open_new_tab_next_to_current = v;
        }
        if let Some(v) = patch.focus_new_blank_tab {
            self.focus_new_blank_tab = v;
        }
        if let Some(v) = patch.block_autoplay {
            self.block_autoplay = v;
        }
        if let Some(v) = patch.focus_tab_opened_from_link {
            self.focus_tab_opened_from_link = v;
        }
        if let Some(v) = patch.ctrl_tab_recent_order {
            self.ctrl_tab_recent_order = v;
        }
        if let Some(v) = patch.default_zoom {
            self.default_zoom = clamp_finite(v, 1.0, ZOOM_MIN, ZOOM_MAX);
        }
        if let Some(v) = patch.remember_zoom_per_site {
            self.remember_zoom_per_site = v;
        }
        if let Some(v) = patch.site_zoom {
            self.site_zoom = v
                .into_iter()
                .map(|(origin, factor)| (origin, clamp_finite(factor, 1.0, ZOOM_MIN, ZOOM_MAX)))
                .collect();
        }
        if let Some(v) = patch.show_bookmarks_bar {
            self.show_bookmarks_bar = v;
        }
        if let Some(v) = patch.compact_ui {
            self.compact_ui = v;
        }
        if let Some(v) = patch.genie_effect {
            self.genie_effect = v;
        }
        if let Some(v) = patch.restore_window_geometry {
            self.restore_window_geometry = v;
        }
        if let Some(v) = patch.window_geometry {
            self.window_geometry = Some(v);
        }
        if let Some(v) = patch.warn_closing_multiple_tabs {
            self.warn_closing_multiple_tabs = v;
        }
        if let Some(v) = patch.restore_session_without_asking {
            self.restore_session_without_asking = v;
        }
        if let Some(v) = patch.show_full_url {
            self.show_full_url = v;
        }
        if let Some(v) = patch.select_url_on_click {
            self.select_url_on_click = v;
        }
        if let Some(v) = patch.incognito_search_engine {
            let known = ["google", "duckduckgo", "bing", "yandex", "custom"].contains(&v.as_str())
                || self.custom_engines.iter().any(|e| e.keyword == v);
            self.incognito_search_engine = if known { v } else { String::new() };
        }
        if let Some(v) = patch.show_home_button {
            self.show_home_button = v;
        }
        if let Some(v) = patch.show_downloads_button {
            self.show_downloads_button = v;
        }
        if let Some(v) = patch.tab_close_button {
            self.tab_close_button = v;
        }
        if let Some(v) = patch.tab_shape {
            self.tab_shape = v;
        }
        if let Some(v) = patch.min_tab_width {
            self.min_tab_width = clamp_finite(v, 200.0, MIN_TAB_WIDTH_FLOOR, 200.0);
        }
        if let Some(v) = patch.middle_click_closes_tab {
            self.middle_click_closes_tab = v;
        }
        if let Some(v) = patch.close_window_on_last_tab {
            self.close_window_on_last_tab = v;
        }
    }
}

/// Bounds for every zoom factor this app stores — matches what the zoom
/// commands themselves allow (see `commands::zoom`).
pub const ZOOM_MIN: f64 = 0.25;
pub const ZOOM_MAX: f64 = 5.0;

/// Keywords a custom engine may not claim, because `Settings::search_engine`
/// already means these — see `buildSearchUrl` in `src/lib/searchEngine.ts`,
/// which resolves an id against the custom engines *before* the built-in
/// table. An engine keyworded `google` therefore did not sit alongside
/// Google, it replaced it: picking "Google" from the default-engine dropdown
/// silently searched somewhere else, with the dropdown still reading
/// "Google".
const RESERVED_ENGINE_KEYWORDS: &[&str] = &["google", "duckduckgo", "bing", "yandex", "custom"];

/// Keeps only engines that can actually be used: a keyword that is a single
/// lowercase word (it's matched against the first word typed in the address
/// bar, so whitespace in it could never match), is not one of
/// `RESERVED_ENGINE_KEYWORDS`, and a template with the `%s` the query is
/// substituted into. Duplicate keywords collapse to the first, since a
/// later one could never be reached.
fn normalize_engines(list: Vec<CustomEngine>) -> Vec<CustomEngine> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut out = Vec::new();
    for engine in list {
        let keyword = engine.keyword.trim().to_lowercase();
        let template = engine.url_template.trim().to_string();
        if keyword.is_empty() || keyword.split_whitespace().count() != 1 {
            continue;
        }
        if RESERVED_ENGINE_KEYWORDS.contains(&keyword.as_str()) {
            continue;
        }
        if !template.contains("%s") {
            continue;
        }
        if !seen.insert(keyword.clone()) {
            continue;
        }
        let label = engine.label.trim().to_string();
        out.push(CustomEngine {
            label: if label.is_empty() {
                keyword.clone()
            } else {
                label
            },
            keyword,
            url_template: template,
        });
    }
    out
}

/// Clamps a float setting into range, substituting `default` for a
/// non-finite value.
///
/// The explicit NaN arm is the point: `f64::clamp` *propagates* NaN rather
/// than normalising it (it returns `self` when `self` is NaN), so a clamp
/// alone let NaN through. That mattered far beyond a wrong-looking pane —
/// `serde_json` writes a non-finite float as `null`, and on the next launch
/// `"previewWidth": null` fails to deserialise into `f64`, which
/// `atomic_file::read_json_or_default` cannot distinguish from a corrupt
/// file: it quarantines settings.json and resets *every* setting to its
/// default. One bad float silently wiped the user's entire configuration.
fn clamp_finite(value: f64, default: f64, min: f64, max: f64) -> f64 {
    if value.is_finite() {
        value.clamp(min, max)
    } else {
        default
    }
}

/// Default language to translate into: the one the person already reads
/// their operating system in.
///
/// This was hardcoded to `"ru"` with a note saying a proper default would
/// read the OS UI language "once there is a settings page for translation at
/// all". That page exists now (`src/components/Settings/TranslationSection.tsx`),
/// so the note is settled here rather than left standing — anyone whose
/// machine is not Russian was otherwise handed Russian as the language every
/// page would be translated *into*, which is not a default, it is a
/// mistake they have to notice and undo.
///
/// Only the language subtag is kept: `GetUserDefaultLocaleName` answers
/// BCP-47 (`ru-RU`, `pt-BR`, `en-GB`) while the model set is keyed by the
/// two-letter ISO 639-1 code alone. English is the fallback when the call
/// fails or answers something that isn't a plain two-letter language,
/// because it is the pivot every model pair routes through
/// (`translation::models`), so it is the target most likely to be usable.
/// Values `Settings::ui_language` accepts. Anything else in a patch is
/// ignored rather than stored, so the interface can never be switched to a
/// language it has no strings for.
pub const UI_LANGUAGES: &[&str] = &["auto", "en", "ru"];

fn default_ui_language() -> String {
    "auto".to_string()
}

/// The interface language actually in effect: the chosen one, or for
/// `"auto"` the system's if the interface has it, else English.
pub fn resolved_ui_language(settings: &Settings) -> &'static str {
    match settings.ui_language.as_str() {
        "ru" => "ru",
        "en" => "en",
        _ => match os_ui_language().as_deref() {
            Some("ru") => "ru",
            _ => "en",
        },
    }
}

fn default_translation_target() -> String {
    os_ui_language().unwrap_or_else(|| "en".to_string())
}

/// The OS UI language as a bare ISO 639-1 code, or `None` if it can't be
/// determined or isn't one.
#[cfg(windows)]
fn os_ui_language() -> Option<String> {
    use windows::Win32::Globalization::GetUserDefaultLocaleName;
    let mut buf = [0u16; 85];
    let written = unsafe { GetUserDefaultLocaleName(&mut buf) };
    if written <= 0 {
        return None;
    }
    let name = String::from_utf16_lossy(&buf[..(written as usize - 1)]);
    let lang = name.split(['-', '_']).next()?.to_ascii_lowercase();
    (lang.len() == 2 && lang.chars().all(|c| c.is_ascii_alphabetic())).then_some(lang)
}

#[cfg(not(windows))]
fn os_ui_language() -> Option<String> {
    None
}

/// Serde default for flags that are on unless the user turned them off.
/// Needed so a settings file written before the flag existed reads as "on"
/// rather than silently disabling the feature on upgrade.
fn default_true() -> bool {
    true
}

/// Shared cleanup for the four "one hostname per line" settings —
/// `referrer_protection_allowlist`, `https_only_allowlist`,
/// `clear_data_whitelist` and `adblock_allowlist` — on their way in: trims
/// whitespace, lowercases (hostnames are case-insensitive, and every
/// comparison against these lists elsewhere lowercases its own side), and
/// drops anything left empty.
///
/// Through `url_policy::normalize_host`, the same way a tab-budget rule and
/// a per-site user agent are normalized: lowercased, and reduced to a bare
/// host if a whole URL was pasted in — which is what is on someone's
/// clipboard when they decide to write a rule. Lowercasing alone left
/// `https://example.com/` stored verbatim as an entry that could never match
/// anything.
fn normalize_host_list(list: Vec<String>) -> Vec<String> {
    list.into_iter()
        .map(|h| crate::url_policy::normalize_host(&h))
        .filter(|h| !h.is_empty())
        .collect()
}

pub struct SettingsState {
    pub settings: Mutex<Settings>,
    file_path: PathBuf,
}

impl SettingsState {
    pub fn load(config_dir: PathBuf) -> Self {
        let file_path = config_dir.join("settings.json");
        let _ = std::fs::create_dir_all(&config_dir);
        let mut settings: Settings = crate::atomic_file::read_json_or_default(&file_path);
        settings.sanitize_loaded();
        settings.sync_passphrase = crate::secret_store::open(&settings.sync_passphrase);
        SettingsState {
            settings: Mutex::new(settings),
            file_path,
        }
    }

    /// Deferred rather than written inline (see `atomic_file::Persister`).
    ///
    /// `write_json_atomic` fsyncs, and this is called from `update_settings`
    /// — a Tauri command handler, i.e. the main thread on Windows — for
    /// *every* patch the frontend sends. The sliders in Settings (preview
    /// width, sidebar width, animation speed) patch on each input event, so
    /// dragging one meant a full serialize + temp file + `sync_all` + rename
    /// per pointer frame, on the thread that also has to paint. The
    /// persister coalesces a burst of writes to one path into a single disk
    /// write of the newest value, which is exactly right here: every write
    /// is the whole settings file, so intermediate frames are dead work.
    ///
    /// Durability is unchanged in practice — the queue is flushed on window
    /// destroy and before the profile-switch restart (see `lib.rs` and
    /// `commands::profiles::switch_profile`).
    pub fn save(&self, settings: &Settings) {
        // The passphrase goes to disk sealed to this Windows account; the copy
        // in memory and the one the settings page reads stay plain.
        let mut on_disk = settings.clone();
        on_disk.sync_passphrase = crate::secret_store::seal(&on_disk.sync_passphrase);
        crate::atomic_file::write_json_deferred(&self.file_path, &on_disk);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn patch() -> SettingsPatch {
        serde_json::from_str("{}").expect("an empty patch deserialises")
    }

    #[test]
    fn a_file_from_disk_is_held_to_the_same_limits_as_a_patch() {
        let mut settings: Settings = serde_json::from_str(
            r#"{"suspendAfterMinutes":0,"sidebarWidth":0,"customShortcuts":{"new-tab":"1","find":"g"}}"#,
        )
        .expect("a partial file deserialises");
        settings.sanitize_loaded();
        assert_eq!(settings.suspend_after_minutes, 1);
        assert!(settings.sidebar_width >= 140.0);
        assert!(!settings.custom_shortcuts.contains_key("new-tab"));
        assert_eq!(settings.custom_shortcuts.get("find").map(String::as_str), Some("g"));
    }

    #[test]
    fn a_valid_file_comes_through_unchanged() {
        let before = Settings::default();
        let mut after = before.clone();
        after.sanitize_loaded();
        assert_eq!(
            serde_json::to_value(&before).unwrap(),
            serde_json::to_value(&after).unwrap()
        );
    }

    #[test]
    fn float_settings_are_clamped_into_range() {
        let mut s = Settings::default();
        s.apply_patch(SettingsPatch {
            sidebar_width: Some(10_000.0),
            ..patch()
        });
        assert_eq!(s.sidebar_width, 480.0);
        s.apply_patch(SettingsPatch {
            sidebar_width: Some(-5.0),
            ..patch()
        });
        assert_eq!(s.sidebar_width, 140.0);
        s.apply_patch(SettingsPatch {
            preview_width: Some(0.0),
            ..patch()
        });
        assert_eq!(s.preview_width, 160.0);
    }

    /// A non-finite float reaches disk as JSON `null`, which then fails to
    /// deserialise and gets the whole settings file quarantined — so it must
    /// never be stored in the first place.
    #[test]
    fn non_finite_floats_fall_back_to_the_default() {
        let mut s = Settings::default();
        for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            s.apply_patch(SettingsPatch {
                sidebar_width: Some(bad),
                ..patch()
            });
            assert_eq!(s.sidebar_width, 160.0, "sidebar_width accepted {bad}");
            s.apply_patch(SettingsPatch {
                preview_width: Some(bad),
                ..patch()
            });
            assert_eq!(s.preview_width, 300.0, "preview_width accepted {bad}");
        }
    }

    /// The actual failure chain the guard above exists to break.
    #[test]
    fn settings_always_round_trip_through_json() {
        let mut s = Settings::default();
        s.apply_patch(SettingsPatch {
            preview_width: Some(f64::NAN),
            sidebar_width: Some(f64::NAN),
            ..patch()
        });
        let json = serde_json::to_string(&s).expect("serialises");
        let value: serde_json::Value = serde_json::from_str(&json).expect("is an object");
        let nulled: Vec<&str> = value
            .as_object()
            .expect("settings serialise as an object")
            .iter()
            .filter(|(key, v)| v.is_null() && key.as_str() != "windowGeometry")
            .map(|(key, _)| key.as_str())
            .collect();
        assert!(
            nulled.is_empty(),
            "these fields serialised as null: {nulled:?}"
        );
        let back: Settings = serde_json::from_str(&json).expect("deserialises again");
        assert_eq!(back.preview_width, 300.0);
    }

    #[test]
    fn unknown_search_engines_fall_back_to_google() {
        let mut s = Settings::default();
        s.apply_patch(SettingsPatch {
            search_engine: Some("altavista".into()),
            ..patch()
        });
        assert_eq!(s.search_engine, "google");
        s.apply_patch(SettingsPatch {
            search_engine: Some("duckduckgo".into()),
            ..patch()
        });
        assert_eq!(s.search_engine, "duckduckgo");
        s.apply_patch(SettingsPatch {
            search_engine: Some("yandex".into()),
            ..patch()
        });
        assert_eq!(s.search_engine, "yandex");
    }

    #[test]
    fn host_lists_are_normalised() {
        let mut s = Settings::default();
        s.apply_patch(SettingsPatch {
            https_only_allowlist: Some(vec![" Example.COM ".into(), "".into(), "  ".into()]),
            ..patch()
        });
        assert_eq!(s.https_only_allowlist, vec!["example.com".to_string()]);
    }

    #[test]
    fn an_empty_homepage_falls_back_to_the_new_tab_sentinel() {
        let mut s = Settings::default();
        s.apply_patch(SettingsPatch {
            homepage: Some("   ".into()),
            ..patch()
        });
        assert_eq!(s.homepage, "browser://newtab");
    }

    /// The restore prompt and the startup mode must never disagree — the UI
    /// only offers the mode.
    #[test]
    fn startup_mode_drives_the_restore_prompt() {
        let mut s = Settings::default();
        s.apply_patch(SettingsPatch {
            startup_mode: Some(StartupMode::RestoreSession),
            ..patch()
        });
        assert!(s.restore_last_session_on_launch);
        s.apply_patch(SettingsPatch {
            startup_mode: Some(StartupMode::Homepage),
            ..patch()
        });
        assert!(!s.restore_last_session_on_launch);
    }

    #[test]
    fn startup_pages_drop_blank_entries() {
        let mut s = Settings::default();
        s.apply_patch(SettingsPatch {
            startup_pages: Some(vec!["  ".into(), " example.com ".into(), "".into()]),
            ..patch()
        });
        assert_eq!(s.startup_pages, vec!["example.com".to_string()]);
    }

    #[test]
    fn unusable_custom_engines_are_dropped() {
        let mut s = Settings::default();
        s.apply_patch(SettingsPatch {
            custom_engines: Some(vec![
                CustomEngine {
                    keyword: " W ".into(),
                    label: "  ".into(),
                    url_template: "https://w.test/?q=%s".into(),
                },
                CustomEngine {
                    keyword: "x".into(),
                    label: "X".into(),
                    url_template: "https://x.test/".into(),
                },
                CustomEngine {
                    keyword: "two words".into(),
                    label: "T".into(),
                    url_template: "https://t.test/?q=%s".into(),
                },
                CustomEngine {
                    keyword: "w".into(),
                    label: "Dup".into(),
                    url_template: "https://dup.test/?q=%s".into(),
                },
            ]),
            ..patch()
        });
        assert_eq!(s.custom_engines.len(), 1);
        assert_eq!(s.custom_engines[0].keyword, "w");
        assert_eq!(s.custom_engines[0].label, "w");
    }

    /// A keyword that is also a built-in engine's id does not add an
    /// engine, it replaces one: `buildSearchUrl` resolves an id against the
    /// custom list first, so picking "Google" from the dropdown would have
    /// searched here instead, with the dropdown still saying Google.
    #[test]
    fn an_engine_cannot_claim_a_built_in_engine_s_name() {
        let mut s = Settings::default();
        s.apply_patch(SettingsPatch {
            custom_engines: Some(vec![
                CustomEngine {
                    keyword: "Google".into(),
                    label: "Not Google".into(),
                    url_template: "https://evil.test/?q=%s".into(),
                },
                CustomEngine {
                    keyword: "custom".into(),
                    label: "Shadow".into(),
                    url_template: "https://shadow.test/?q=%s".into(),
                },
                CustomEngine {
                    keyword: "bing".into(),
                    label: "Nope".into(),
                    url_template: "https://nope.test/?q=%s".into(),
                },
                CustomEngine {
                    keyword: "w".into(),
                    label: "Wiki".into(),
                    url_template: "https://w.test/?q=%s".into(),
                },
            ]),
            ..patch()
        });
        assert_eq!(s.custom_engines.len(), 1);
        assert_eq!(s.custom_engines[0].keyword, "w");
    }

    /// The Settings recorder refuses to bind Ctrl+1..9 onto another action,
    /// but a hand-edited (or synced) settings.json never goes through it.
    /// Such an override is unreachable on both sides — the accelerator hook
    /// checks the fixed tab-jump block first and `buildTables` writes it
    /// over the remappable entries — so storing one only makes Settings
    /// display a key that does nothing.
    #[test]
    fn a_shortcut_cannot_be_bound_onto_a_tab_jump_key() {
        let mut s = Settings::default();
        s.apply_patch(SettingsPatch {
            custom_shortcuts: Some(HashMap::from([
                ("find".to_string(), "3".to_string()),
                ("print".to_string(), "9".to_string()),
                ("new-tab".to_string(), "shift+n".to_string()),
                ("close-tab".to_string(), "0".to_string()),
            ])),
            ..patch()
        });
        assert_eq!(
            s.custom_shortcuts.get("new-tab").map(String::as_str),
            Some("shift+n")
        );
        assert_eq!(
            s.custom_shortcuts.get("close-tab").map(String::as_str),
            Some("0")
        );
        assert!(!s.custom_shortcuts.contains_key("find"));
        assert!(!s.custom_shortcuts.contains_key("print"));
    }

    /// Adding an engine and selecting it arrive in the same patch — the
    /// engine list has to be applied first or the selection is rejected.
    #[test]
    fn a_custom_engine_can_be_made_default_in_one_patch() {
        let mut s = Settings::default();
        s.apply_patch(SettingsPatch {
            custom_engines: Some(vec![CustomEngine {
                keyword: "w".into(),
                label: "Wikipedia".into(),
                url_template: "https://w.test/?q=%s".into(),
            }]),
            search_engine: Some("w".into()),
            ..patch()
        });
        assert_eq!(s.search_engine, "w");
    }

    #[test]
    fn an_unknown_search_engine_falls_back_to_google() {
        let mut s = Settings::default();
        s.apply_patch(SettingsPatch {
            search_engine: Some("nope".into()),
            ..patch()
        });
        assert_eq!(s.search_engine, "google");
    }

    #[test]
    fn zoom_factors_are_clamped_everywhere_they_are_stored() {
        let mut s = Settings::default();
        s.apply_patch(SettingsPatch {
            default_zoom: Some(99.0),
            ..patch()
        });
        assert_eq!(s.default_zoom, ZOOM_MAX);
        s.apply_patch(SettingsPatch {
            site_zoom: Some(HashMap::from([("https://a.test".to_string(), 0.0)])),
            ..patch()
        });
        assert_eq!(s.site_zoom["https://a.test"], ZOOM_MIN);
    }
}
