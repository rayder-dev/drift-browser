//! Small privacy helpers that have no state of their own: cleaning an address,
//! recognising a look-alike host name, and the script that gives a page the
//! privacy signals and protections asked for in Settings.

/// Query parameters that exist only to follow a person from one site to the
/// next. Deliberately short and conservative: each one here is a pure marker –
/// no site needs it to show the page – and anything that might carry state
/// (`ref`, `source`, session or token parameters) is left alone.
const TRACKING_PARAMS: &[&str] = &[
    "fbclid", "gclid", "gclsrc", "dclid", "gbraid", "wbraid", "msclkid", "yclid", "ysclid", "twclid",
    "ttclid", "li_fat_id", "igshid", "igsh", "mc_eid", "mc_cid", "_hsenc", "_hsmi", "mkt_tok",
    "vero_id", "oly_enc_id", "oly_anon_id", "wickedid", "rb_clickid", "s_cid",
];

fn is_tracking_param(key: &str) -> bool {
    let key = key.to_ascii_lowercase();
    key.starts_with("utm_") || TRACKING_PARAMS.contains(&key.as_str())
}

/// `url` without its tracking parameters, or `None` when it has none (or is
/// not an ordinary web address). The rest of the query keeps its order and its
/// exact spelling: it is cut apart on `&` and put back, never re-encoded.
pub fn strip_tracking_params(url: &str) -> Option<String> {
    let mut parsed = tauri::Url::parse(url).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    let query = parsed.query()?.to_string();
    let mut kept = Vec::new();
    let mut removed = false;
    for piece in query.split('&') {
        let key = piece.split_once('=').map_or(piece, |(key, _)| key);
        if !piece.is_empty() && is_tracking_param(key) {
            removed = true;
        } else {
            kept.push(piece);
        }
    }
    if !removed {
        return None;
    }
    let kept: Vec<&str> = kept.into_iter().filter(|p| !p.is_empty()).collect();
    if kept.is_empty() {
        parsed.set_query(None);
    } else {
        parsed.set_query(Some(&kept.join("&")));
    }
    Some(parsed.to_string())
}

// ------------------------------------------------------------------ look-alikes

/// Decodes one Punycode label (RFC 3492), the part after `xn--`.
fn punycode_decode(input: &str) -> Option<Vec<char>> {
    const BASE: u32 = 36;
    const T_MIN: u32 = 1;
    const T_MAX: u32 = 26;
    const SKEW: u32 = 38;
    const DAMP: u32 = 700;
    let (basic, extended) = match input.rfind('-') {
        Some(i) => (&input[..i], &input[i + 1..]),
        None => ("", input),
    };
    let mut output: Vec<char> = basic.chars().collect();
    let (mut n, mut i, mut bias) = (128u32, 0u32, 72u32);
    let digits: Vec<u8> = extended.bytes().collect();
    let mut pos = 0;
    while pos < digits.len() {
        let old_i = i;
        let (mut w, mut k) = (1u32, BASE);
        loop {
            let byte = *digits.get(pos)?;
            pos += 1;
            let digit = match byte {
                b'a'..=b'z' => (byte - b'a') as u32,
                b'A'..=b'Z' => (byte - b'A') as u32,
                b'0'..=b'9' => (byte - b'0') as u32 + 26,
                _ => return None,
            };
            i = i.checked_add(digit.checked_mul(w)?)?;
            let t = if k <= bias {
                T_MIN
            } else if k >= bias + T_MAX {
                T_MAX
            } else {
                k - bias
            };
            if digit < t {
                break;
            }
            w = w.checked_mul(BASE - t)?;
            k += BASE;
        }
        let len = output.len() as u32 + 1;
        let mut delta = i - old_i;
        delta /= if old_i == 0 { DAMP } else { 2 };
        delta += delta / len;
        let mut k2 = 0;
        while delta > ((BASE - T_MIN) * T_MAX) / 2 {
            delta /= BASE - T_MIN;
            k2 += BASE;
        }
        bias = k2 + (BASE - T_MIN + 1) * delta / (delta + SKEW);
        n = n.checked_add(i / len)?;
        i %= len;
        output.insert(i as usize, char::from_u32(n)?);
        i += 1;
    }
    Some(output)
}

#[derive(PartialEq, Eq, Clone, Copy)]
enum Script {
    Latin,
    Cyrillic,
    Greek,
    Other,
}

fn script_of(c: char) -> Option<Script> {
    match c {
        'a'..='z' | 'A'..='Z' | '\u{00C0}'..='\u{024F}' => Some(Script::Latin),
        '\u{0400}'..='\u{052F}' => Some(Script::Cyrillic),
        '\u{0370}'..='\u{03FF}' => Some(Script::Greek),
        c if c.is_alphabetic() => Some(Script::Other),
        _ => None,
    }
}

/// Letters of other alphabets that are drawn exactly like a Latin one.
fn looks_latin(c: char) -> bool {
    matches!(
        c,
        'а' | 'с' | 'е' | 'о' | 'р' | 'х' | 'у' | 'і' | 'ј' | 'ѕ' | 'ԁ' | 'ԛ' | 'ԝ' | 'ӏ' | 'ο' | 'ν' | 'ρ' | 'ɡ'
    )
}

/// Whether `host` (as the URL parser hands it over, so internationalised names
/// are in their `xn--` form) imitates a Latin-script name with letters from
/// another script.
///
/// Two patterns are caught: letters of several scripts inside one label, which
/// no real name has, and a label made only of Latin look-alikes (all Cyrillic
/// "аррӏе") under an ASCII top-level domain. A Russian name under `.рф` is
/// never flagged, and neither is an ordinary Cyrillic word under `.com`
/// unless every one of its letters happens to be a look-alike.
pub fn is_lookalike_host(host: &str) -> bool {
    let labels: Vec<&str> = host.split('.').collect();
    if !labels.iter().any(|l| l.to_ascii_lowercase().starts_with("xn--")) {
        return false;
    }
    let last = labels.len() - 1;
    let top_is_ascii = !labels[last].to_ascii_lowercase().starts_with("xn--");
    for (index, label) in labels.iter().enumerate() {
        let lower = label.to_ascii_lowercase();
        let Some(encoded) = lower.strip_prefix("xn--") else { continue };
        let Some(chars) = punycode_decode(encoded) else {
            // Not valid Punycode: no browser should show it as a name.
            return true;
        };
        let mut distinct: Vec<Script> = Vec::new();
        for script in chars.iter().filter_map(|c| script_of(*c)) {
            if !distinct.contains(&script) {
                distinct.push(script);
            }
        }
        let confusable_scripts = distinct
            .iter()
            .filter(|s| matches!(s, Script::Latin | Script::Cyrillic | Script::Greek))
            .count();
        if confusable_scripts >= 2 {
            return true;
        }
        let letters: Vec<char> = chars.iter().copied().filter(|c| c.is_alphabetic()).collect();
        if index != last && top_is_ascii && !letters.is_empty() && letters.iter().all(|c| looks_latin(*c)) {
            return true;
        }
    }
    false
}

/// `host` as a person would read it: each `xn--` label turned back into the
/// letters it stands for. What the warning page shows next to the real,
/// encoded name, so the difference is visible at a glance.
pub fn unicode_host(host: &str) -> String {
    host.split('.')
        .map(|label| {
            let lower = label.to_ascii_lowercase();
            match lower.strip_prefix("xn--").and_then(punycode_decode) {
                Some(chars) => chars.into_iter().collect::<String>(),
                None => label.to_string(),
            }
        })
        .collect::<Vec<_>>()
        .join(".")
}

// --------------------------------------------------------------------- script

/// The words of the insecure-form warning.
pub struct InsecureFormTexts {
    pub message: String,
    pub dismiss: String,
}

/// The page-side half of the privacy settings: the signals
/// (`globalPrivacyControl`, `doNotTrack`), the approximate position, and the
/// warning before a password goes into an http page. Added to every tab's
/// document-start scripts, so a change in Settings reaches tabs opened
/// afterwards (the request headers change at once, for every tab).
///
/// `texts` is the warning's words, already in the interface language.
pub fn page_script(
    gpc: bool,
    dnt: bool,
    approximate_location: bool,
    warn_insecure_forms: bool,
    texts: &InsecureFormTexts,
) -> String {
    if !(gpc || dnt || approximate_location || warn_insecure_forms) {
        return String::new();
    }
    let message = js_string(&texts.message);
    let dismiss = js_string(&texts.dismiss);
    format!(
        r#"(function () {{
  if (window.__driftPrivacy) return;
  window.__driftPrivacy = true;
  function define(proto, name, value) {{
    try {{ Object.defineProperty(proto, name, {{ get: function () {{ return value; }}, configurable: true }}); }} catch (e) {{}}
  }}
  if ({gpc}) define(Navigator.prototype, 'globalPrivacyControl', true);
  if ({dnt}) define(Navigator.prototype, 'doNotTrack', '1');
  if ({approx} && window.Geolocation && Geolocation.prototype) {{
    // On the prototype, not on `navigator.geolocation` itself: a replacement
    // on the one object is skipped by `Geolocation.prototype.getCurrentPosition
    // .call(navigator.geolocation, …)`, which handed a page the exact position
    // the setting promises it never gets.
    var geo = Geolocation.prototype;
    var rough = function (p) {{
      var c = p.coords;
      return {{
        coords: {{
          latitude: Math.round(c.latitude * 10) / 10,
          longitude: Math.round(c.longitude * 10) / 10,
          accuracy: Math.max(c.accuracy || 0, 10000),
          altitude: null, altitudeAccuracy: null, heading: null, speed: null
        }},
        timestamp: p.timestamp
      }};
    }};
    var wrap = function (name) {{
      var original = geo[name];
      if (typeof original !== 'function') return;
      try {{
        Object.defineProperty(geo, name, {{
          configurable: true,
          writable: true,
          value: function (ok, fail, options) {{
            return original.call(this, typeof ok === 'function' ? function (p) {{ ok(rough(p)); }} : ok, fail, options);
          }}
        }});
      }} catch (e) {{}}
    }};
    wrap('getCurrentPosition');
    wrap('watchPosition');
  }}
  if ({warn} && window.top === window && location.protocol === 'http:') {{
    var h = location.hostname;
    if (h !== 'localhost' && !/^127\./.test(h) && h !== '[::1]' && !/\.localhost$/.test(h)) {{
      var shown = false;
      document.addEventListener('focusin', function (e) {{
        var t = e.target;
        if (shown || !t || t.tagName !== 'INPUT' || t.type !== 'password') return;
        shown = true;
        var bar = document.createElement('div');
        bar.setAttribute('role', 'alert');
        bar.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483647;display:flex;gap:12px;align-items:center;justify-content:center;padding:8px 12px;background:#b3261e;color:#fff;font:13px/1.35 system-ui,sans-serif;';
        var text = document.createElement('span');
        text.textContent = {message};
        var close = document.createElement('button');
        close.textContent = {dismiss};
        close.style.cssText = 'border:1px solid #fff;background:transparent;color:#fff;border-radius:4px;padding:2px 8px;cursor:pointer;font:inherit;';
        close.addEventListener('click', function () {{ bar.remove(); }});
        bar.appendChild(text);
        bar.appendChild(close);
        (document.body || document.documentElement).appendChild(bar);
      }}, true);
    }}
  }}
}})();"#,
        gpc = gpc,
        dnt = dnt,
        approx = approximate_location,
        warn = warn_insecure_forms,
    )
}

/// `page_script` for the settings as they are now, in the interface language.
/// What a tab's builder adds next to the fingerprint script.
pub fn script_for(app: &tauri::AppHandle) -> String {
    use tauri::Manager;
    let (gpc, dnt, approximate, warn) = {
        let state = app.state::<crate::settings::storage::SettingsState>();
        let settings = state.settings.lock();
        (
            settings.send_gpc,
            settings.send_dnt,
            settings.approximate_location,
            settings.warn_insecure_forms,
        )
    };
    let russian = crate::ui_text::russian(app);
    let texts = InsecureFormTexts {
        message: crate::ui_text::tr(
            russian,
            "This page is not secure: a password typed here can be intercepted.",
        )
        .to_string(),
        dismiss: crate::ui_text::tr(russian, "Got it").to_string(),
    };
    page_script(gpc, dnt, approximate, warn, &texts)
}

/// Sets how hard the engine's own tracking prevention works for the profile
/// this webview belongs to (`Settings::tracking_prevention`). It is a profile
/// setting, so one webview speaks for all that share it; it is applied from
/// each tab as it is made, and again to every open tab when the setting
/// changes. Best effort: an older runtime without the interface keeps its own
/// default.
#[cfg(windows)]
pub fn apply_tracking_prevention(
    webview2: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    level: &str,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Profile3, ICoreWebView2_13, COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_BALANCED,
        COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_BASIC, COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_NONE,
        COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_STRICT,
    };
    use windows::core::Interface;
    let Ok(webview13) = webview2.cast::<ICoreWebView2_13>() else { return };
    let Ok(profile) = (unsafe { webview13.Profile() }) else { return };
    let Ok(profile3) = profile.cast::<ICoreWebView2Profile3>() else { return };
    let level = match level {
        "off" => COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_NONE,
        "basic" => COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_BASIC,
        "strict" => COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_STRICT,
        _ => COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_BALANCED,
    };
    let _ = unsafe { profile3.SetPreferredTrackingPreventionLevel(level) };
}

/// `apply_tracking_prevention` for every open tab, after the setting changed.
#[cfg(windows)]
pub fn apply_tracking_prevention_to_all_tabs(app: &tauri::AppHandle, level: &str) {
    use tauri::Manager;
    let ids: Vec<String> = app
        .state::<crate::state::browser_state::BrowserState>()
        .tabs
        .lock()
        .iter()
        .map(|t| t.id.clone())
        .collect();
    for id in ids {
        let Some(webview) = app.get_webview(&crate::state::tab_state::tab_webview_label(&id)) else {
            continue;
        };
        let level = level.to_string();
        let _ = webview.with_webview(move |platform| {
            if let Ok(core) = unsafe { platform.controller().CoreWebView2() } {
                apply_tracking_prevention(&core, &level);
            }
        });
    }
}

/// `value` as a JavaScript string literal.
fn js_string(value: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "\"\"".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tracking_parameters_go_and_the_rest_stays_as_written() {
        assert_eq!(
            strip_tracking_params("https://example.com/a?id=5&utm_source=x&fbclid=abc&q=a%20b#top").as_deref(),
            Some("https://example.com/a?id=5&q=a%20b#top")
        );
        assert_eq!(
            strip_tracking_params("https://example.com/?utm_medium=mail&gclid=1").as_deref(),
            Some("https://example.com/")
        );
    }

    #[test]
    fn a_clean_address_is_left_alone() {
        assert_eq!(strip_tracking_params("https://example.com/a?id=5"), None);
        assert_eq!(strip_tracking_params("https://example.com/"), None);
        assert_eq!(strip_tracking_params("https://example.com/?ref=home&token=1"), None);
        assert_eq!(strip_tracking_params("mailto:a@b.c?utm_source=x"), None);
        assert_eq!(strip_tracking_params("not a url"), None);
    }

    #[test]
    fn punycode_decodes_known_names() {
        let decode = |s: &str| punycode_decode(s).map(|c| c.into_iter().collect::<String>());
        assert_eq!(decode("bcher-kva").as_deref(), Some("bücher"));
        assert_eq!(decode("80ak6aa92e").as_deref(), Some("аррӏе"));
    }

    #[test]
    fn a_cyrillic_a_among_latin_letters_is_flagged() {
        // "pаypal" with a Cyrillic а.
        assert!(is_lookalike_host("xn--pypal-4ve.com"));
    }

    #[test]
    fn an_all_cyrillic_copy_of_a_latin_name_is_flagged() {
        assert!(is_lookalike_host("xn--80ak6aa92e.com"));
    }

    #[test]
    fn honest_international_names_are_not() {
        assert!(!is_lookalike_host("example.com"));
        assert!(!is_lookalike_host("xn--bcher-kva.de"));
        // россия.рф
        assert!(!is_lookalike_host("xn--h1alffa9f.xn--p1ai"));
    }

    #[test]
    fn the_page_script_is_empty_when_nothing_is_asked_for() {
        let texts = InsecureFormTexts { message: "m".into(), dismiss: "d".into() };
        assert!(page_script(false, false, false, false, &texts).is_empty());
        let on = page_script(true, false, false, false, &texts);
        assert!(on.contains("globalPrivacyControl"));
    }

    #[test]
    fn the_warning_words_cannot_break_out_of_the_script() {
        let texts = InsecureFormTexts { message: "\"; alert(1); \"".into(), dismiss: "x".into() };
        let script = page_script(false, false, false, true, &texts);
        assert!(script.contains("\\\"; alert(1); \\\""));
    }
}
