use serde::Serialize;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TabInfo {
    pub id: String,
    pub url: String,
    pub title: String,
    pub incognito: bool,
}

/// A tab's activity signals, tracked so the idle-suspend sweep
/// (`commands::suspension::run_idle_sweep`) can decide whether it's safe to
/// suspend without asking the frontend. Lives in `BrowserState.activity`,
/// keyed by tab id — absent entries default to "just became active,
/// everything false", the same as a freshly-created tab.
#[derive(Clone)]
pub struct TabActivity {
    /// Last instant this tab was known to be relevant (became the active
    /// tab, started playing audio, or gained unsaved input) — the idle sweep
    /// compares `now - last_active` against the configured timeout.
    pub last_active: std::time::Instant,
    pub playing_audio: bool,
    /// The two sources `playing_audio` is made of. The engine's flag only
    /// rises for sound that is actually non-silent, so a long "silence"
    /// video never set it; the page's own report of an unmuted media element
    /// playing covers that. The tab counts as playing while either holds.
    pub engine_audio: bool,
    pub element_audio: bool,
    /// Whether this tab has played audible media at any point in its current
    /// document — sticky where `playing_audio` is momentary.
    ///
    /// It is what the media panel lists: a tab paused from that panel must
    /// stay on it (with a play button) instead of vanishing the instant it
    /// falls silent, and a page merely *containing* a `<video>` nobody
    /// started should never appear there at all. Reset by navigation, since
    /// the script that reports it starts again with the new document.
    pub has_played_audio: bool,
    pub has_unsaved_input: bool,
    pub pinned: bool,
    /// Per-tab opt-out set via the UI, independent of the global setting.
    pub suspension_disabled: bool,
}

impl Default for TabActivity {
    fn default() -> Self {
        TabActivity {
            last_active: std::time::Instant::now(),
            playing_audio: false,
            engine_audio: false,
            element_audio: false,
            has_played_audio: false,
            has_unsaved_input: false,
            pinned: false,
            suspension_disabled: false,
        }
    }
}

impl TabInfo {
    pub fn webview_label(&self) -> String {
        tab_webview_label(&self.id)
    }
}

pub fn tab_webview_label(id: &str) -> String {
    format!("tab-{id}")
}
