/// Registered as a Tauri `initialization_script` on every tab webview (see
/// `commands::tabs::attach_tab_webview`), so it's present before the page's
/// own scripts run — same wiring as `find::FIND_SCRIPT`.
///
/// Reports two live activity signals back to Rust so the idle-suspend sweep
/// (`commands::suspension::run_idle_sweep`) can tell whether a tab is safe to
/// suspend without asking the frontend:
///   - `report_tab_audio`: whether any `<video>`/`<audio>` element on the
///     page is currently playing and unmuted.
///   - `report_tab_dirty`: whether any form field has been edited since the
///     page loaded (cleared on `submit`, and implicitly on the next
///     navigation since this script re-injects fresh into the new document).
///
/// Also exposes `window.__driftSuspension.capture()`, called via
/// `webview.eval` right before a tab is suspended — reads the scroll
/// position and current form field values and reports them via
/// `save_tab_snapshot` so `commands::tabs::attach_tab_webview` can restore
/// them once the tab is resumed and the page reloads.
///
/// Every call here goes through `invoke`, which content webviews *can*
/// technically call any command through (see capabilities/plugin-tab.json's
/// note — there's no ACL enforcement for this app's own commands). The
/// commands this script calls are safe to expose to untrusted page JS
/// specifically because each one derives the tab id from the caller's own
/// (unspoofable) webview label rather than trusting an id argument — see
/// `commands/suspension.rs`.
pub const SUSPENSION_SCRIPT: &str = r#"
(function () {
  if (window.__driftSuspension) return;

  var invoke = function (cmd, args) {
    try {
      return window.__TAURI__.core.invoke("plugin:page-bridge|" + cmd, args);
    } catch (e) {
      return Promise.resolve();
    }
  };

  var lastAudio = false;
  // Sticky for the life of this document: once a tab has made a sound, the
  // media panel keeps listing it so it can be started again after being
  // paused. Pages that merely contain a <video> nobody ever started never
  // set it, which is what keeps that panel a list of things making noise
  // rather than a list of every page with a player on it.
  var everPlayed = false;
  function checkAudio() {
    var media = document.querySelectorAll('video, audio');
    var playing = false;
    for (var i = 0; i < media.length; i++) {
      var el = media[i];
      if (!el.paused && !el.ended && !el.muted && el.volume > 0) {
        playing = true;
        break;
      }
    }
    if (playing !== lastAudio) {
      lastAudio = playing;
      everPlayed = everPlayed || playing;
      // Only the top document speaks for the tab: a frame's report would
      // overwrite the page's own, so players inside frames are left to the
      // engine's signal.
      if (window !== window.top) return;
      invoke('report_tab_audio', { playing: playing, everPlayed: everPlayed });
    }
  }
  ['play', 'pause', 'volumechange', 'ended', 'emptied'].forEach(function (evt) {
    document.addEventListener(evt, checkAudio, true);
  });

  // Coalesce mutation-driven checks. Observing the whole document subtree
  // means this fires for *every* DOM mutation, and checkAudio runs a full
  // querySelectorAll over the document each time – on a feed-style SPA that
  // mutates continuously (YouTube, Twitter) that was burning measurable CPU
  // in every tab, all the time. Media elements appearing is not urgent, so
  // batching to one check per animation frame is indistinguishable in
  // behaviour while collapsing mutation storms into a single pass.
  var audioCheckQueued = false;
  function queueAudioCheck() {
    if (audioCheckQueued) return;
    audioCheckQueued = true;
    var run = function () {
      audioCheckQueued = false;
      checkAudio();
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(run);
    } else {
      setTimeout(run, 100);
    }
  }
  // This script runs at document-create time, before the page has even an
  // <html> element – on every document, not only the about:blank
  // placeholder – so the document itself is what is watched: observing
  // `document.documentElement` threw there, and guarding it meant the
  // observer was never set up at all.
  new MutationObserver(queueAudioCheck).observe(document, {
    childList: true,
    subtree: true,
  });
  setInterval(checkAudio, 5000);

  var dirty = false;
  function markDirty() {
    if (dirty) return;
    dirty = true;
    invoke('report_tab_dirty', { dirty: true });
  }
  document.addEventListener('input', markDirty, true);
  document.addEventListener('change', markDirty, true);
  document.addEventListener('submit', function () {
    if (!dirty) return;
    dirty = false;
    invoke('report_tab_dirty', { dirty: false });
  }, true);

  function captureFormValues() {
    var values = [];
    var fields = document.querySelectorAll('input, textarea, select');
    for (var i = 0; i < fields.length; i++) {
      var el = fields[i];
      if (!el.name && !el.id) continue;
      if (el.type === 'password' || el.type === 'file') continue;
      var key = el.name || el.id;
      if (el.type === 'checkbox' || el.type === 'radio') {
        values.push([key, el.checked, 'checked']);
      } else {
        values.push([key, el.value, 'value']);
      }
    }
    return values;
  }

  window.__driftSuspension = {
    capture: function () {
      var snapshot = {
        scrollY: window.scrollY,
        scrollX: window.scrollX,
        formValues: captureFormValues(),
      };
      invoke('save_tab_snapshot', { data: JSON.stringify(snapshot) });
    },
  };
})();
"#;

/// Built fresh per resume rather than shipped as a static const — embeds the
/// suspended tab's captured snapshot (scroll position + form field values,
/// produced by `SUSPENSION_SCRIPT`'s `capture()`) as a JSON literal, `eval`'d
/// once the resumed page finishes loading (see
/// `commands::tabs::attach_tab_webview`'s `on_page_load` handler). Best
/// effort: only applies to fields present on the reloaded page, silently
/// skips anything that no longer exists.
/// Largest state snapshot kept for one tab.
///
/// A real one is scroll position plus the values of whatever form fields
/// the page has — kilobytes, and this leaves room for a long draft in a
/// textarea. The cap exists because the command that fills it is on the
/// `page-bridge`, which every `http(s)` origin has: a page can call it
/// directly with a string of any size, and the entry then sits in
/// `BrowserState::tab_snapshots` until that tab next loads or closes. That
/// is memory held in the browser process rather than the page's own
/// renderer, so it does not even show up against the tab.
pub const MAX_SNAPSHOT_BYTES: usize = 512 * 1024;

pub fn restore_script(snapshot_json: &str) -> String {
    let literal = serde_json::from_str::<serde_json::Value>(snapshot_json)
        .ok()
        .as_ref()
        .and_then(|v| serde_json::to_string(v).ok())
        .unwrap_or_else(|| "null".to_string());
    format!(
        r#"(function () {{
  var snapshot;
  try {{ snapshot = {literal}; }} catch (e) {{ return; }}
  if (!snapshot) return;
  (snapshot.formValues || []).forEach(function (entry) {{
    var key = entry[0], value = entry[1], kind = entry[2];
    var el = document.getElementsByName(key)[0] || document.getElementById(key);
    if (!el) return;
    if (kind === 'checked') {{
      el.checked = !!value;
    }} else {{
      el.value = value;
    }}
  }});
  window.scrollTo(snapshot.scrollX || 0, snapshot.scrollY || 0);
}})();"#
    )
}

/// Derives a tab id from a webview's own label — the same
/// caller-identity-from-label trick `commands::plugins` uses (see e.g.
/// `plugin_bridge_send`), so `commands::suspension`'s report_* commands can
/// trust which tab called them without a spoofable id argument.
pub fn tab_id_from_label(webview: &tauri::Webview) -> Result<String, String> {
    webview
        .label()
        .strip_prefix("tab-")
        .map(|s| s.to_string())
        .ok_or_else(|| "not called from a tab webview".to_string())
}
