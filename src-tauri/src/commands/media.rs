use tauri::{AppHandle, Manager, Webview};

use crate::state::browser_state::{BrowserState, TabMediaSettings};
use crate::state::tab_state::tab_webview_label;
use crate::suspension::tab_id_from_label;

#[cfg(windows)]
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_8;
#[cfg(windows)]
use windows::core::Interface;

#[tauri::command]
pub fn request_picture_in_picture(app: AppHandle, id: String) -> Result<(), String> {
    app.state::<BrowserState>()
        .pip_pending
        .lock()
        .insert(id.clone(), std::time::Instant::now());
    // The person asked for this: frames of this tab may now hand their
    // picture up (see `pip_frame_allowed`).
    app.state::<BrowserState>()
        .pip_armed
        .lock()
        .insert(id.clone(), std::time::Instant::now());

    app.get_webview(&tab_webview_label(&id))
        .ok_or_else(|| format!("no webview for tab \"{id}\""))?
        // Same reasoning as `set_tab_playing`: Picture-in-Picture is opened
        // from the toolbar, and the mirrored `<video autoplay>` it builds
        // would otherwise be disarmed by the autoplay block.
        .eval(format!(
            "{}{}",
            crate::autoplay::allow_call(),
            crate::pip::TRIGGER_SCRIPT
        ))
        .map_err(|e| e.to_string())
}

/// Fired once Drift's Picture-in-Picture window closes (see `crate::pip`,
/// which is the only such window there is). The tab that spawned it may no longer be the
/// active one (the user can freely switch tabs while a video floats in its
/// own OS-level window), so this re-activates it — matching what a user
/// clicking the PiP window's "back to tab" arrow expects. Trusts only the
/// calling webview's own label, same as `commands::suspension`'s report_*
/// commands.
#[tauri::command]
pub fn pip_left(app: AppHandle, webview: Webview) -> Result<(), String> {
    let id = tab_id_from_label(&webview)?;

    let label = app.state::<BrowserState>().pip_windows.lock().remove(&id);
    if let Some(label) = label {
        if let Some(window) = app.get_webview_window(&label) {
            let _ = window.destroy();
        }
    }

    let is_active = app.state::<BrowserState>().is_active_tab(&id);
    if !is_active {
        if let Some(webview) = app.get_webview(&tab_webview_label(&id)) {
            let _ = webview.hide();
        }
    }

    crate::browser_window::emit_to_tab_window(&app, &id, "pip-return-to-tab", id.clone());
    Ok(())
}

/// Announces that this tab is about to request a Picture-in-Picture window,
/// so `on_new_window` lets it through instead of turning it into a tab.
///
/// The toolbar path sets this itself (it is the thing doing the asking); a
/// page's own PiP button has no way to, which is what this exists for. Same
/// short-lived, claimed-once note either way — see `BrowserState::pip_pending`.
#[tauri::command]
pub fn pip_opening(app: AppHandle, webview: Webview) -> Result<(), String> {
    let id = tab_id_from_label(&webview)?;
    app.state::<BrowserState>()
        .pip_pending
        .lock()
        .insert(id, std::time::Instant::now());
    Ok(())
}

/// How long after the toolbar button a frame may still be asked for its
/// picture: the whole probe-then-mirror exchange, with room for a slow player.
const PIP_ARM_WINDOW: std::time::Duration = std::time::Duration::from_secs(20);

/// Whether the person has just asked this tab for Picture-in-Picture.
///
/// A frame's PiP agent (see `crate::pip`) answers messages from the page
/// above it by streaming its own video or canvas back. The frame cannot tell
/// the browser's script from the embedding page's -- both are scripts in the
/// page above it -- so without this, any site could embed a frame of another
/// site the visitor is signed in to and read its picture. Only the toolbar
/// button arms a tab, and it is not something a page can press.
///
/// Reachable from any frame of any page; the tab is the caller's own webview,
/// and the answer only ever says whether the person asked.
#[tauri::command]
pub fn pip_frame_allowed(app: AppHandle, webview: Webview) -> Result<bool, String> {
    let id = tab_id_from_label(&webview)?;
    Ok(pip_is_armed(&app, &id))
}

fn pip_is_armed(app: &AppHandle, tab_id: &str) -> bool {
    app.state::<BrowserState>()
        .pip_armed
        .lock()
        .get(tab_id)
        .is_some_and(|at| at.elapsed() < PIP_ARM_WINDOW)
}

/// Picture-in-Picture could not open for this tab — written to the log with
/// the page's own reason, since nothing on screen says why. Reachable from
/// any page, so the reason is only ever logged, cut short, and never acted
/// on.
#[tauri::command]
pub fn pip_failed(webview: Webview, reason: String) -> Result<(), String> {
    let id = tab_id_from_label(&webview)?;
    let reason: String = reason
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(300)
        .collect();
    let url = webview.url().map(|u| u.to_string()).unwrap_or_default();
    log::warn!(
        "tab {id}: picture-in-picture did not open on {}: {reason}",
        crate::url_policy::normalize_host(&url)
    );
    Ok(())
}

/// The browser's accent colour, for the Picture-in-Picture window's progress
/// bar. `None` until the chrome has reported its theme. The value was
/// validated as a plain colour when reported (`page_theme::set_page_theme`),
/// and the window only ever sets it as a CSS custom property.
#[tauri::command]
pub fn pip_accent() -> Option<String> {
    crate::page_theme::reported().map(|p| p.accent)
}

/// Starts an OS window drag on this tab's Picture-in-Picture window.
///
/// The window has no system titlebar to grab, and the usual web answer
/// (`-webkit-app-region: drag`) needs a runtime feature that isn't on here —
/// so the drag strip in `crate::pip` calls this on pointerdown instead and
/// lets the window manager take over from there.
///
/// Called from the page that opened PiP (the handler is registered from its
/// script, so it runs in that page's context), which is why the tab is
/// identified by the calling webview's own label like every other
/// page-bridge command.
#[tauri::command]
pub fn pip_start_drag(app: AppHandle, webview: Webview) -> Result<(), String> {
    let id = tab_id_from_label(&webview)?;
    let label = app
        .state::<BrowserState>()
        .pip_windows
        .lock()
        .get(&id)
        .cloned()
        .ok_or("no picture-in-picture window for this tab")?;
    app.get_webview_window(&label)
        .ok_or("picture-in-picture window is gone")?
        .start_dragging()
        .map_err(|e| e.to_string())
}

/// Mutes/unmutes a tab's audio output at the WebView2 level (`ICoreWebView2_8::SetIsMuted`)
/// — silences everything on the page (autoplay, a paused-then-resumed
/// video, a later `<audio>` element), unlike muting one element from JS.
///
/// The decision is also recorded in `BrowserState::muted_tabs` so it can be
/// reapplied to a rebuilt webview. WebView2 doesn't reset mute on
/// navigation, which is why this used to be treated as fire-and-forget
/// frontend-only state — but *suspension* doesn't navigate, it destroys the
/// webview, and the replacement `resume_tab_impl` builds comes up unmuted.
/// See `apply_muted_state`, called from the page-load handler the way the
/// per-tab zoom reapply already is.
#[tauri::command]
pub fn set_tab_muted(app: AppHandle, id: String, muted: bool) -> Result<(), String> {
    if !app.state::<BrowserState>().tabs.lock().iter().any(|t| t.id == id) {
        return Err(format!("no tab \"{id}\""));
    }
    {
        let state = app.state::<BrowserState>();
        let mut muted_tabs = state.muted_tabs.lock();
        if muted {
            muted_tabs.insert(id.clone());
        } else {
            muted_tabs.remove(&id);
        }
    }
    // Told to the chrome, which draws the strip's mute badge from its own
    // copy: muting from the media panel (another webview) left the strip
    // showing the tab as audible, and unmuting there left a stale badge.
    crate::browser_window::emit_to_tab_window(&app, &id, "tab-muted-changed", serde_json::json!({ "id": id, "muted": muted }),
    );

    // A suspended tab has no webview. The choice is still recorded above —
    // this used to fail before recording it, so a tab muted while asleep
    // woke up with its sound on and the strip still showing it muted — and
    // the page-load handler applies it when the tab is rebuilt.
    let Some(webview) = app.get_webview(&tab_webview_label(&id)) else {
        return Ok(());
    };

    #[cfg(windows)]
    {
        webview
            .with_webview(move |platform_webview| {
                if let Ok(webview2) = unsafe { platform_webview.controller().CoreWebView2() } {
                    if let Ok(webview2_8) = webview2.cast::<ICoreWebView2_8>() {
                        let _ = unsafe { webview2_8.SetIsMuted(muted) };
                    }
                }
            })
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(windows))]
    {
        let _ = (webview, muted);
    }

    Ok(())
}

/// Re-mutes `webview` if its tab is in `BrowserState::muted_tabs`.
///
/// Only ever *applies* mute, never clears it: a freshly built webview is
/// already unmuted, so there is nothing to undo for a tab the user hasn't
/// muted. Called on every page load rather than only on resume — the extra
/// state lookup is trivial next to a navigation, and it means no future
/// webview-rebuilding path can forget to call it.
#[cfg(windows)]
pub fn apply_muted_state(app: &AppHandle, webview: &tauri::Webview, id: &str) {
    if !app.state::<BrowserState>().muted_tabs.lock().contains(id) {
        return;
    }
    let _ = webview.with_webview(move |platform_webview| {
        if let Ok(webview2) = unsafe { platform_webview.controller().CoreWebView2() } {
            if let Ok(webview2_8) = webview2.cast::<ICoreWebView2_8>() {
                let _ = unsafe { webview2_8.SetIsMuted(true) };
            }
        }
    });
}

/// One entry in the media panel: a tab that has played sound in its current
/// document. `playing` is whether it is making sound *now*, `muted` whether
/// its audio is off at the WebView2 level.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudibleTab {
    pub id: String,
    pub title: String,
    pub url: String,
    pub playing: bool,
    pub muted: bool,
}

/// Every tab with sound to answer for, in tab-strip order.
///
/// Listed off `has_played_audio` rather than `playing_audio` so pausing a
/// tab from the panel doesn't make it disappear out from under the pointer —
/// see that field for why a page merely containing a player never appears.
#[tauri::command]
pub fn list_audible_tabs(app: AppHandle) -> Vec<AudibleTab> {
    let state = app.state::<BrowserState>();
    let tabs = state.tabs.lock().clone();
    let activity = state.activity.lock();
    let muted = state.muted_tabs.lock();
    tabs.into_iter()
        .filter_map(|tab| {
            let entry = activity.get(&tab.id)?;
            if !entry.has_played_audio {
                return None;
            }
            Some(AudibleTab {
                playing: entry.playing_audio,
                muted: muted.contains(&tab.id),
                id: tab.id,
                title: tab.title,
                url: tab.url,
            })
        })
        .collect()
}

/// Pauses or resumes a tab's media from outside the page.
///
/// Resuming plays back exactly what this paused — the elements are marked as
/// they are stopped — rather than whatever happens to be paused in the
/// document. Without that, "play" on a page with a paused advert and a
/// paused film starts both, and on a page whose player was already paused
/// before the user ever opened this panel it starts something they had
/// deliberately stopped.
///
/// Nothing is reported back from here: pausing fires the page's own `pause`
/// event, which `SUSPENSION_SCRIPT` already watches, so the panel learns the
/// new state through the same path as any other pause.
#[tauri::command]
pub fn set_tab_playing(app: AppHandle, id: String, playing: bool) -> Result<(), String> {
    let webview = app
        .get_webview(&tab_webview_label(&id))
        .ok_or_else(|| format!("no webview for tab \"{id}\""))?;
    // Resuming from the media panel or a media key is the person acting,
    // even though the click landed in the chrome rather than on the page.
    // Without saying so, `crate::autoplay`'s block rejects `PLAY_SCRIPT`'s
    // own `play()` and the button silently does nothing — that script
    // swallows the rejection by design.
    let script = if playing {
        format!("{}{PLAY_SCRIPT}", crate::autoplay::allow_call())
    } else {
        PAUSE_SCRIPT.to_string()
    };
    webview.eval(script).map_err(|e| e.to_string())
}

/// Marks what it stops, so `PLAY_SCRIPT` can start the same elements again.
const PAUSE_SCRIPT: &str = r#"
(function () {
  var media = document.querySelectorAll('video, audio');
  for (var i = 0; i < media.length; i++) {
    var el = media[i];
    if (!el.paused && !el.ended) {
      el.dataset.driftPaused = '1';
      el.pause();
    }
  }
})();
"#;

const PLAY_SCRIPT: &str = r#"
(function () {
  var media = document.querySelectorAll('video, audio');
  for (var i = 0; i < media.length; i++) {
    var el = media[i];
    if (el.dataset.driftPaused !== '1') continue;
    delete el.dataset.driftPaused;
    // A play() rejection (autoplay policy, element torn down mid-call) is
    // not something to report from here – the panel reflects whatever the
    // page then says about itself.
    var started = el.play();
    if (started && started.catch) started.catch(function () {});
  }
})();
"#;

/// The tab a media key should act on.
///
/// Whatever is making sound right now; failing that, the last tab that did
/// (and is presumably paused). Ties go to the most recently active tab —
/// with two players open, the one the user touched last is the one they mean.
/// `None` when nothing in this window has ever played, in which case the key
/// press is left alone for whatever else on the system wants it.
fn media_key_target(app: &AppHandle) -> Option<(String, bool)> {
    let state = app.state::<BrowserState>();
    let tabs = state.tabs.lock().clone();
    let activity = state.activity.lock();
    let pick = |playing_only: bool| {
        tabs.iter()
            .filter_map(|tab| {
                let entry = activity.get(&tab.id)?;
                let eligible = if playing_only {
                    entry.playing_audio
                } else {
                    entry.has_played_audio
                };
                eligible.then(|| (tab.id.clone(), entry.playing_audio, entry.last_active))
            })
            .max_by_key(|(_, _, last_active)| *last_active)
    };
    pick(true)
        .or_else(|| pick(false))
        .map(|(id, playing, _)| (id, playing))
}

/// What the Play/Pause key does: stop whatever is playing, or start again
/// whatever this stopped.
///
/// Registered as a system-wide hotkey (see `lib.rs`), so it works with the
/// browser in the background — which is when the key is actually reached for.
pub fn toggle_media_key(app: &AppHandle) {
    let Some((id, playing)) = media_key_target(app) else {
        log::info!("media key: nothing has played in this window");
        return;
    };
    log::info!(
        "media key: {} tab {id}",
        if playing { "pausing" } else { "playing" }
    );
    if let Err(e) = set_tab_playing(app.clone(), id, !playing) {
        log::warn!("media key could not reach that tab: {e}");
    }
}

/// The Stop key. Pausing rather than unloading: nothing in a browser tab
/// answers to "stop" the way a music player does, and a paused video is what
/// anybody pressing it here means.
pub fn stop_media_key(app: &AppHandle) {
    let Some((id, true)) = media_key_target(app) else {
        return;
    };
    if let Err(e) = set_tab_playing(app.clone(), id, false) {
        log::warn!("media stop could not reach that tab: {e}");
    }
}

/// Sets a tab's playback speed. `None` gives the page back its own.
///
/// Stored as well as pushed, because the page it is pushed into is replaced
/// by the next navigation and destroyed by a suspension — `apply_media_settings`
/// puts it back. See `crate::media_control` for why this is script rather
/// than an engine call the way muting is.
#[tauri::command]
pub fn set_tab_playback_rate(app: AppHandle, id: String, rate: Option<f64>) -> Result<(), String> {
    {
        let state = app.state::<BrowserState>();
        let mut settings = state.media_settings.lock();
        let entry = settings.entry(id.clone()).or_default();
        entry.rate = rate;
        if entry.rate.is_none() && entry.volume.is_none() {
            settings.remove(&id);
        }
    }
    push_media_settings(&app, &id);
    Ok(())
}

/// Sets a tab's volume, 0.0–1.0. `None` gives the page back its own.
///
/// Independent of muting: a muted tab keeps its level, so unmuting returns
/// to where it was rather than to full volume.
#[tauri::command]
pub fn set_tab_volume(app: AppHandle, id: String, volume: Option<f64>) -> Result<(), String> {
    let volume = volume.map(|v| v.clamp(0.0, 1.0));
    {
        let state = app.state::<BrowserState>();
        let mut settings = state.media_settings.lock();
        let entry = settings.entry(id.clone()).or_default();
        entry.volume = volume;
        if entry.rate.is_none() && entry.volume.is_none() {
            settings.remove(&id);
        }
    }
    push_media_settings(&app, &id);
    Ok(())
}

/// This tab's chosen speed and volume, for the panel to render.
#[tauri::command]
pub fn get_tab_media_settings(app: AppHandle, id: String) -> TabMediaSettings {
    app.state::<BrowserState>()
        .media_settings
        .lock()
        .get(&id)
        .copied()
        .unwrap_or_default()
}

/// Pushes a tab's stored speed/volume into its live page.
fn push_media_settings(app: &AppHandle, id: &str) {
    let settings = app
        .state::<BrowserState>()
        .media_settings
        .lock()
        .get(id)
        .copied()
        .unwrap_or_default();
    let Some(webview) = app.get_webview(&tab_webview_label(id)) else {
        return;
    };
    let rate = settings
        .rate
        .map(|r| r.to_string())
        .unwrap_or_else(|| "null".into());
    let volume = settings
        .volume
        .map(|v| v.to_string())
        .unwrap_or_else(|| "null".into());
    let _ = webview.eval(format!(
        "window.__driftMedia&&(window.__driftMedia.setRate({rate}),window.__driftMedia.setVolume({volume}));"
    ));
}

/// Re-applies a tab's speed and volume after a navigation or a resume.
///
/// Only for tabs that have an entry, so an ordinary tab costs one map lookup
/// per page load and nothing is evaluated in it. Same discipline as
/// `apply_muted_state` above.
pub fn apply_media_settings(app: &AppHandle, id: &str) {
    if !app
        .state::<BrowserState>()
        .media_settings
        .lock()
        .contains_key(id)
    {
        return;
    }
    push_media_settings(app, id);
}
