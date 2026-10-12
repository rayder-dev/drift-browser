use std::collections::HashSet;

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, Webview};

use crate::settings::storage::SettingsState;
use crate::state::browser_state::BrowserState;
use crate::suspension::tab_id_from_label;

/// Fraction of total physical RAM tab renderer processes may use together
/// before `run_memory_pressure_sweep` starts suspending background tabs to
/// bring it back down. Fixed rather than a setting — same tuning-constant
/// treatment as `SWEEP_INTERVAL` in `lib.rs`. Scales with whatever RAM is
/// actually installed, so this stays out of the way on a high-RAM machine
/// and kicks in early on a constrained one, without needing to detect
/// "this is an old computer" any more directly than that.
const MEMORY_PRESSURE_RATIO: f64 = 0.5;

/// Called by `suspension::SUSPENSION_SCRIPT` whenever the `<video>`/`<audio>`
/// elements it can see start or stop. Trusts only the calling webview's own
/// label (never a caller-supplied id) — see `tab_id_from_label`'s doc
/// comment.
///
/// Only its sticky half (`ever_played`, see `TabActivity::has_played_audio`)
/// is taken any more. Whether the tab is making sound right now comes from
/// the engine (`install_audio_tracking`): the script could not see a player
/// inside an `<iframe>` (every embedded video), inside a shadow root, or
/// sound made with Web Audio, and with a copy of it in every frame, the
/// frames' reports overwrote one another — so only YouTube's own page
/// reliably showed as playing.
#[tauri::command]
pub fn report_tab_audio(
    app: AppHandle,
    webview: Webview,
    playing: bool,
    ever_played: bool,
) -> Result<(), String> {
    let id = tab_id_from_label(&webview)?;
    announce_audio(&app, &id, AudioSource::Element(playing), ever_played || playing);
    Ok(())
}

/// Which of a tab's two audio signals a report is about (see
/// `TabActivity::engine_audio`).
enum AudioSource {
    Engine(bool),
    Element(bool),
}

/// Records whether a tab is audible (`playing`, when known) and has ever
/// been, and broadcasts it as `tab-audio-changed` — for the speaker icon on
/// the tab (`TabCard`'s `audibleTabIds`), the media panel and the idle
/// sweep. Broadcast app-wide rather than to the main window alone, because
/// the media panel renders in the overlay webview, which is a different
/// window and never saw an `emit_to("main", …)`.
fn announce_audio(app: &AppHandle, id: &str, source: AudioSource, ever_played: bool) {
    let (playing, ever_played, changed) = {
        let state = app.state::<BrowserState>();
        let mut activity = state.activity.lock();
        let entry = activity.entry(id.to_string()).or_default();
        let before = (entry.playing_audio, entry.has_played_audio);
        match source {
            AudioSource::Engine(on) => entry.engine_audio = on,
            AudioSource::Element(on) => entry.element_audio = on,
        }
        entry.playing_audio = entry.engine_audio || entry.element_audio;
        entry.has_played_audio |= ever_played || entry.playing_audio;
        let after = (entry.playing_audio, entry.has_played_audio);
        (after.0, after.1, before != after)
    };
    if changed {
        let _ = app.emit(
            "tab-audio-changed",
            json!({ "id": id, "playing": playing, "everPlayed": ever_played }),
        );
    }
}

/// Follows the engine's own "this page is making sound" state for a tab —
/// every source counts: any frame, any player, Web Audio — and reports it
/// through `announce_audio`. Muting a tab does not clear it, as in Chrome,
/// so a muted tab still shows that it is playing.
#[cfg(windows)]
pub fn install_audio_tracking(
    webview2: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    app: AppHandle,
    tab_id: String,
) {
    use webview2_com::IsDocumentPlayingAudioChangedEventHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_8;
    use windows::core::Interface;

    let Ok(webview2_8) = webview2.cast::<ICoreWebView2_8>() else {
        return;
    };
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Arc;

    // The engine's flag drops during any quiet moment in a video or a song,
    // which made the speaker badge blink off and on. Starting is announced at
    // once; stopping only after the sound has stayed gone for a while. Each
    // report bumps the generation, so a stop that was followed by more sound
    // is cancelled.
    const STOP_DELAY: std::time::Duration = std::time::Duration::from_millis(2500);
    let generation = Arc::new(AtomicU64::new(0));

    let handler = IsDocumentPlayingAudioChangedEventHandler::create(Box::new(move |sender, _| {
        let Some(sender) = sender.and_then(|s| s.cast::<ICoreWebView2_8>().ok()) else {
            return Ok(());
        };
        let mut playing = windows::core::BOOL(0);
        if unsafe { sender.IsDocumentPlayingAudio(&mut playing) }.is_ok() {
            // A tab showing one of Drift's own error pages is making sound only
            // if its game is: short tones that would make the speaker badge
            // flash on and off with every wingbeat. Not media, so not shown.
            let own_page = app.state::<BrowserState>().error_urls.lock().contains_key(&tab_id);
            let playing = playing.as_bool() && !own_page;
            let mine = generation.fetch_add(1, Ordering::SeqCst) + 1;
            if playing {
                announce_audio(&app, &tab_id, AudioSource::Engine(true), false);
            } else {
                let (app, tab_id, generation) = (app.clone(), tab_id.clone(), generation.clone());
                std::thread::spawn(move || {
                    std::thread::sleep(STOP_DELAY);
                    if generation.load(Ordering::SeqCst) == mine {
                        announce_audio(&app, &tab_id, AudioSource::Engine(false), false);
                    }
                });
            }
        }
        Ok(())
    }));
    let mut token = 0i64;
    let _ = unsafe { webview2_8.add_IsDocumentPlayingAudioChanged(&handler, &mut token) };
}

/// Called by `suspension::SUSPENSION_SCRIPT` whenever a form field is edited
/// (or the form is submitted, clearing it back to `false`).
#[tauri::command]
pub fn report_tab_dirty(app: AppHandle, webview: Webview, dirty: bool) -> Result<(), String> {
    let id = tab_id_from_label(&webview)?;
    app.state::<BrowserState>()
        .activity
        .lock()
        .entry(id)
        .or_default()
        .has_unsaved_input = dirty;
    Ok(())
}

/// Called by `suspension::SUSPENSION_SCRIPT`'s `capture()`, itself triggered
/// by an `eval` right before a tab is suspended (see
/// `commands::tabs::suspend_tab_impl`). Stores the scroll position + form
/// values so `commands::tabs::attach_tab_webview` can restore them once the
/// tab is resumed.
///
/// Requires a pending `snapshot_waiter` for this tab id. `tab_id_from_label`
/// only proves the caller is *some* frame inside this tab's webview — wry
/// injects the IPC bridge into every frame on Windows, including a
/// cross-origin `<iframe>` the top page embeds, and that iframe's own script
/// can call this exact command directly, with a forged `data`, independent
/// of `SUSPENSION_SCRIPT`. Nothing here can tell that call apart from a real
/// one by origin (Tauri resolves ACLs against the webview's own top-level
/// URL, not the calling frame's — see `url_policy`'s doc comments), so the
/// only frames of any legitimate call are known instead: `capture()` is only
/// ever `eval`'d by `suspend_tab_impl`, which registers the waiter this
/// checks *before* firing that `eval`. A call with no matching waiter did
/// not come from that path, whatever it claims — dropped rather than stored,
/// so it can no longer sit in `tab_snapshots` indefinitely and later get
/// replayed into the top page's own form fields by `restore_script`.
#[tauri::command]
pub fn save_tab_snapshot(app: AppHandle, webview: Webview, data: String) -> Result<(), String> {
    let id = tab_id_from_label(&webview)?;
    let state = app.state::<BrowserState>();
    if !state.snapshot_waiters.lock().contains_key(&id) {
        return Ok(());
    }
    if data.len() <= crate::suspension::MAX_SNAPSHOT_BYTES {
        state.tab_snapshots.lock().insert(id.clone(), data);
    } else {
        log::warn!(
            "tab {id} reported a {} byte state snapshot; keeping none (limit {})",
            data.len(),
            crate::suspension::MAX_SNAPSHOT_BYTES
        );
        state.tab_snapshots.lock().remove(&id);
    }
    state.signal_snapshot(&id);
    Ok(())
}

/// Mirrors the chrome-side pinned state (`TabSystemContext`'s
/// `pinnedTabIds`, which is otherwise frontend-only) into Rust so the idle
/// sweep can exclude pinned tabs without asking the frontend each time.
/// Called from trusted chrome, not page JS, so `id` is taken as given.
#[tauri::command]
pub fn set_tab_pinned(app: AppHandle, id: String, pinned: bool) -> Result<(), String> {
    app.state::<BrowserState>()
        .activity
        .lock()
        .entry(id)
        .or_default()
        .pinned = pinned;
    Ok(())
}

/// Per-tab "never suspend this tab" opt-out, independent of the global
/// `suspendInactiveTabs` setting. Called from trusted chrome.
#[tauri::command]
pub fn set_tab_suspension_disabled(
    app: AppHandle,
    id: String,
    disabled: bool,
) -> Result<(), String> {
    app.state::<BrowserState>()
        .activity
        .lock()
        .entry(id)
        .or_default()
        .suspension_disabled = disabled;
    Ok(())
}

/// Manually suspend a tab right now, bypassing the idle timeout — e.g. a
/// "Suspend tab" context-menu action. Still refuses to suspend the active
/// tab (see `commands::tabs::suspend_tab_impl`).
#[tauri::command]
pub async fn suspend_tab(app: AppHandle, id: String) -> Result<(), String> {
    crate::commands::tabs::suspend_tab_impl(&app, &id).await
}

/// Rebuilds a suspended tab's webview on demand — e.g. selecting it from a
/// tab-switcher UI without actually switching to it yet. `switch_tab` also
/// calls this internally when the tab it's switching to is suspended.
#[tauri::command]
pub async fn resume_tab(app: AppHandle, id: String) -> Result<(), String> {
    crate::commands::tabs::resume_tab_impl(&app, &id).await
}

/// Background sweep, run every `SWEEP_INTERVAL` from a `tokio::time::interval`
/// task started once in `lib.rs`'s `setup()`. For each open tab, checks
/// whether it's eligible for automatic suspension and, if so, suspends it.
///
/// A tab is left alone if: it's the active tab, it's pinned, it's playing
/// audio, it has unsaved form input, suspension is disabled for it
/// specifically, it's already suspended, or global suspension is turned off
/// in settings. Otherwise, once it's been inactive longer than
/// `settings.suspend_after_minutes`, it's suspended.
pub async fn run_idle_sweep(app: &AppHandle) {
    let settings_enabled;
    let timeout;
    {
        let settings_state = app.state::<SettingsState>();
        let settings = settings_state.settings.lock();
        settings_enabled = settings.suspend_inactive_tabs;
        timeout = std::time::Duration::from_secs(settings.suspend_after_minutes as u64 * 60);
    }
    if !settings_enabled {
        return;
    }

    let state = app.state::<BrowserState>();
    let now = std::time::Instant::now();

    let candidates: Vec<String> = suspension_candidates(&state)
        .into_iter()
        .filter(|(_, last_active)| now.duration_since(*last_active) >= timeout)
        .map(|(id, _)| id)
        .collect();

    for id in candidates {
        let _ = crate::commands::tabs::suspend_tab_impl(app, &id).await;
    }
}

/// Tabs eligible for suspension right now, ignoring how long they've been
/// idle: not on screen, not already suspended, not pinned, not playing
/// audio, no unsaved input, and suspension not disabled for it specifically.
/// Shared by `run_idle_sweep` (which additionally requires the idle timeout
/// to have elapsed) and `run_memory_pressure_sweep` (which does not — it
/// reacts to memory usage, not elapsed time).
///
/// "Not on screen" rather than "not the active tab" — see
/// `BrowserState::on_screen_tab_ids`. Only the active id used to be spared,
/// and `last_active` is refreshed solely by *becoming* active, so a
/// split-view pane the user was reading (but had not clicked) aged like an
/// untouched background tab and had its webview torn out from under it after
/// the idle timeout, leaving a blank pane on screen. The memory-pressure
/// sweep was worse: it waits for no timeout at all, so it went for exactly
/// those least-recently-activated visible panes first. A tab feeding a
/// Picture-in-Picture window had the same problem unless it happened to be
/// playing audible sound. The throttle sweep has always asked the right
/// question (see commands::throttle) — this now asks the same one.
fn suspension_candidates(state: &BrowserState) -> Vec<(String, std::time::Instant)> {
    let on_screen = state.on_screen_tab_ids();
    let tabs = state.tabs.lock();
    let activity = state.activity.lock();
    let suspended = state.suspended.lock();
    tabs.iter()
        .filter(|tab| !on_screen.contains(&tab.id))
        .filter(|tab| !suspended.contains(&tab.id))
        .filter_map(|tab| {
            let a = activity.get(&tab.id);
            let excluded = a
                .map(|a| {
                    a.pinned || a.playing_audio || a.has_unsaved_input || a.suspension_disabled
                })
                .unwrap_or(false);
            if excluded {
                return None;
            }
            let last_active = a
                .map(|a| a.last_active)
                .unwrap_or_else(std::time::Instant::now);
            Some((tab.id.clone(), last_active))
        })
        .collect()
}

/// Background sweep, run alongside `run_idle_sweep` from the same
/// `SWEEP_INTERVAL` tick in `lib.rs`'s `setup()`. Where the idle sweep
/// suspends a tab once it personally has sat idle long enough, this reacts
/// to the browser's *total* memory footprint: once tab renderer processes
/// together use more than `MEMORY_PRESSURE_RATIO` of the machine's physical
/// RAM, it suspends the least-recently-used eligible background tabs (same
/// exclusions as the idle sweep, minus the idle-timeout requirement) until
/// usage drops back under that line. This is what keeps the browser usable
/// on RAM-constrained machines where a background tab would otherwise sit
/// alive for the full idle timeout regardless of how much memory pressure
/// it's contributing to in the meantime.
pub async fn run_memory_pressure_sweep(app: &AppHandle) {
    let enabled = app
        .state::<SettingsState>()
        .settings
        .lock()
        .suspend_under_memory_pressure;
    if !enabled {
        return;
    }

    let Some(total_ram) = crate::memory::total_system_ram_bytes() else {
        return;
    };
    let threshold = (total_ram as f64 * MEMORY_PRESSURE_RATIO) as u64;

    let (tx, rx) = tokio::sync::oneshot::channel();
    let app_for_sample = app.clone();
    let hop = app.run_on_main_thread(move || {
        let mut tx = Some(tx);
        crate::memory::sample(app_for_sample, move |result| {
            if let Some(tx) = tx.take() {
                let _ = tx.send(result);
            }
        });
    });
    if hop.is_err() {
        return;
    }
    let Ok(samples) = rx.await else {
        return;
    };

    let mut seen_pids = HashSet::new();
    let mut total_bytes = 0u64;
    let mut bytes_by_tab = std::collections::HashMap::new();
    for t in samples {
        if seen_pids.insert(t.pid) {
            total_bytes += t.bytes;
        }
        bytes_by_tab.insert(t.id, t.bytes);
    }
    if total_bytes <= threshold {
        return;
    }

    let state = app.state::<BrowserState>();
    let mut candidates = suspension_candidates(&state);
    candidates.sort_by_key(|(_, last_active)| *last_active);

    let mut remaining = total_bytes;
    for (id, _) in candidates {
        if remaining <= threshold {
            break;
        }
        let freed = bytes_by_tab.get(&id).copied().unwrap_or(0);
        let _ = crate::commands::tabs::suspend_tab_impl(app, &id).await;
        remaining = remaining.saturating_sub(freed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::browser_state::SplitPane;
    use crate::state::tab_state::TabInfo;

    fn tab(id: &str) -> TabInfo {
        TabInfo {
            id: id.into(),
            url: "https://example.com/".into(),
            title: "Example".into(),
            incognito: false,
        }
    }

    fn pane(tab_id: &str) -> SplitPane {
        SplitPane {
            tab_id: tab_id.into(),
            left_frac: 0.0,
            top_frac: 0.0,
            width_frac: 0.5,
            height_frac: 1.0,
        }
    }

    fn ids(candidates: Vec<(String, std::time::Instant)>) -> Vec<String> {
        let mut out: Vec<String> = candidates.into_iter().map(|(id, _)| id).collect();
        out.sort();
        out
    }

    /// The whole point of `on_screen_tab_ids`: a pane the user is reading is
    /// not the active tab, and suspending it empties a pane in front of them.
    #[test]
    fn a_split_view_pane_is_never_a_candidate() {
        let state = BrowserState::default();
        *state.tabs.lock() = vec![tab("a"), tab("b"), tab("c")];
        state.set_active_in("main", Some("a".into()));
        state.split_panes.lock().insert("main".into(), vec![pane("a"), pane("b")]);

        assert_eq!(ids(suspension_candidates(&state)), ["c"]);
    }

    /// Same for a tab feeding a Picture-in-Picture window — it is being
    /// watched, and audible sound is not what makes that true.
    #[test]
    fn a_tab_playing_into_picture_in_picture_is_never_a_candidate() {
        let state = BrowserState::default();
        *state.tabs.lock() = vec![tab("a"), tab("b")];
        state.set_active_in("main", Some("a".into()));
        state.pip_windows.lock().insert("b".into(), "pip-b".into());

        assert!(ids(suspension_candidates(&state)).is_empty());
    }

    #[test]
    fn an_ordinary_background_tab_still_is_one() {
        let state = BrowserState::default();
        *state.tabs.lock() = vec![tab("a"), tab("b")];
        state.set_active_in("main", Some("a".into()));

        assert_eq!(ids(suspension_candidates(&state)), ["b"]);
    }
}
