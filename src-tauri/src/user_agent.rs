//! Keeps the host engine's vendor out of everything Drift announces about
//! itself — the `User-Agent` header, the `navigator.userAgent` string page
//! JS reads, and the `Sec-CH-UA` client-hint brand list.
//!
//! Out of the box the engine identifies itself with an `Edg/<version>`
//! token and lists "Microsoft Edge" among its client-hint brands, so every
//! site a user visits — and any `navigator.userAgent` check on the page —
//! sees the underlying engine's vendor rather than this browser. This
//! module rewrites both to say `Drift` instead.
//!
//! What deliberately *stays*: the `Mozilla/5.0 … AppleWebKit/537.36 (KHTML,
//! like Gecko) Chrome/<version> Safari/537.36` skeleton. Those tokens are
//! not branding any more, they are the compatibility contract every engine
//! (including Firefox and Safari) sends and that server-side and
//! client-side sniffing is written against — dropping the `Chrome/` token
//! specifically makes sites serve a fallback experience or refuse to load,
//! which is why Brave, Vivaldi, Opera and Arc all keep it and append their
//! own token exactly the way this does.

/// Token appended so the browser is identifiable as itself.
fn drift_token() -> String {
    format!("Drift/{}", env!("CARGO_PKG_VERSION"))
}

/// Strips the host engine's `Edg/<version>` token from a user-agent string
/// and appends Drift's own. Idempotent — re-running it on an
/// already-rewritten string changes nothing, which matters because
/// `install` reads back whatever is currently set.
pub fn debrand(ua: &str) -> String {
    let token = drift_token();
    let mut parts: Vec<&str> = ua
        .split_whitespace()
        .filter(|part| !part.starts_with("Edg/") && !part.starts_with("Edge/"))
        .filter(|part| !part.starts_with("Drift/"))
        .collect();
    let owned = token.clone();
    parts.push(&owned);
    parts.join(" ")
}

/// Rewrites a `Sec-CH-UA` / `Sec-CH-UA-Full-Version-List` brand list,
/// dropping the host vendor's entry and adding Drift's.
///
/// The header is a list of `"<brand>";v="<version>"` entries. The
/// deliberately-nonsensical `"Not.A/Brand"` entry that engines include to
/// break naive parsers is left exactly where it is — removing it would be
/// its own kind of fingerprintable oddity.
pub fn debrand_client_hint(value: &str) -> String {
    let version = env!("CARGO_PKG_VERSION")
        .split('.')
        .next()
        .unwrap_or("0")
        .to_string();
    let mut entries: Vec<String> = value
        .split(',')
        .map(|entry| entry.trim().to_string())
        .filter(|entry| !entry.is_empty())
        .filter(|entry| {
            let lowered = entry.to_lowercase();
            !lowered.contains("microsoft edge") && !lowered.contains("\"drift\"")
        })
        .collect();
    entries.push(format!("\"Drift\";v=\"{version}\""));
    entries.join(", ")
}

/// Whether Drift rewrites the engine's identity. On.
///
/// Every channel has to say the same thing or bot checks notice: the
/// `User-Agent` header (rewritten per request in `adblock::webview_filter`,
/// which also covers a page's very first request, before `install` has run),
/// `navigator.userAgent` (`install`), the `Sec-CH-UA` header (the filter) and
/// `navigator.userAgentData` (`brands_script`).
pub const REBRAND: bool = true;

/// Applies `debrand` to a tab's webview settings, so `navigator.userAgent`
/// reports it.
///
/// Best-effort: on a runtime too old to expose the user-agent setting the
/// engine's default is used unchanged, which is strictly better than
/// failing to create the tab.
#[cfg(windows)]
pub fn install(webview2: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2) {
    if !REBRAND {
        return;
    }
    use webview2_com::take_pwstr;
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings2;
    use windows::core::{Interface, HSTRING, PWSTR};

    let Ok(settings) = (unsafe { webview2.Settings() }) else {
        return;
    };
    let Ok(settings2) = settings.cast::<ICoreWebView2Settings2>() else {
        log::warn!("runtime has no user-agent setting; leaving the default in place");
        return;
    };

    let mut current = PWSTR::null();
    if unsafe { settings2.UserAgent(&mut current) }.is_err() {
        return;
    }
    let current = take_pwstr(current);
    if current.is_empty() {
        return;
    }
    let rewritten = debrand(&current);
    if let Err(e) = unsafe { settings2.SetUserAgent(&HSTRING::from(rewritten)) } {
        log::warn!("could not set the user agent: {e}");
    }
}

/// Page-side counterpart to `debrand_client_hint`: rewrites what
/// `navigator.userAgentData` reports.
///
/// The `Sec-CH-UA` *header* rewrite in `adblock::webview_filter` covers what
/// servers see, but the same brand list is also readable from page script,
/// where it is built in the renderer and never passes through that hook —
/// so without this, one line of JS still names the host engine's vendor.
///
/// Overrides the accessors on `NavigatorUAData.prototype`, not on the object
/// `navigator.userAgentData` hands out: that getter returns a *new* object on
/// every read, so a property defined on one instance was gone by the next
/// `navigator.userAgentData` — the earlier version of this never took effect,
/// and sites kept reading "Microsoft Edge" from the brand list. Everything
/// else `NavigatorUAData` exposes (platform, mobile, and any field a future
/// runtime adds) keeps working untouched. Runs in every frame, since a
/// subframe's script can read this just as easily as the top document's.
pub fn brands_script() -> String {
    if !REBRAND {
        return String::new();
    }
    let version = env!("CARGO_PKG_VERSION").split('.').next().unwrap_or("0");
    let full_version = env!("CARGO_PKG_VERSION");
    format!(
        r##"(function () {{
  if (typeof NavigatorUAData === "undefined") return;
  var proto = NavigatorUAData.prototype;
  function rebrand(list, version) {{
    if (!list || typeof list.filter !== "function") return list;
    var out = list.filter(function (b) {{
      return !/microsoft edge/i.test(b && b.brand ? b.brand : "");
    }});
    out.push({{ brand: "Drift", version: version }});
    return out;
  }}
  var desc = Object.getOwnPropertyDescriptor(proto, "brands");
  if (desc && desc.get) {{
    var realBrands = desc.get;
    try {{
      Object.defineProperty(proto, "brands", {{
        configurable: true,
        enumerable: desc.enumerable,
        get: function () {{ return rebrand(realBrands.call(this), "{version}"); }},
      }});
    }} catch (e) {{}}
  }}
  // The high-entropy call returns its own copies of the same lists, so it
  // has to be wrapped as well or one `await` undoes all of the above.
  var realHighEntropy = proto.getHighEntropyValues;
  if (typeof realHighEntropy === "function") {{
    try {{
      Object.defineProperty(proto, "getHighEntropyValues", {{
        configurable: true,
        writable: true,
        value: function (hints) {{
          return realHighEntropy.call(this, hints).then(function (values) {{
            if (values && values.brands) values.brands = rebrand(values.brands, "{version}");
            if (values && values.fullVersionList) {{
              values.fullVersionList = rebrand(values.fullVersionList, "{full_version}");
            }}
            return values;
          }});
        }},
      }});
    }} catch (e) {{}}
  }}
  // `toJSON()` serialises the same lists.
  var realToJSON = proto.toJSON;
  if (typeof realToJSON === "function") {{
    try {{
      Object.defineProperty(proto, "toJSON", {{
        configurable: true,
        writable: true,
        value: function () {{
          var json = realToJSON.call(this);
          if (json && json.brands) json.brands = rebrand(json.brands, "{version}");
          return json;
        }},
      }});
    }} catch (e) {{}}
  }}
}})();"##
    )
}

/// User agent for the download client (`downloads::manager`), which fetches
/// over `reqwest` rather than through a webview and so can't read the one
/// `install` sets. Same shape, same reasoning about the compatibility
/// tokens — plenty of servers gate a download URL on the request looking
/// like it came from a browser and redirect to a marketing page otherwise.
pub fn download_user_agent() -> String {
    format!(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
         (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 {}",
        drift_token()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removes_the_engine_vendor_token_and_adds_our_own() {
        let ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
                  (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.2478.51";
        let out = debrand(ua);
        assert!(!out.contains("Edg/"));
        assert!(out.contains("Drift/"));
        assert!(out.contains("Chrome/124.0.0.0"));
        assert!(out.contains("Safari/537.36"));
        assert!(out.starts_with("Mozilla/5.0"));
    }

    /// `install` reads back whatever is currently set, so a second pass over
    /// an already-rewritten string must not stack up `Drift/` tokens.
    #[test]
    fn debranding_is_idempotent() {
        let once = debrand("Mozilla/5.0 Chrome/124.0.0.0 Edg/124.0.0.0");
        assert_eq!(once, debrand(&once));
        assert_eq!(once.matches("Drift/").count(), 1);
    }

    #[test]
    fn drops_the_vendor_brand_from_client_hints() {
        let out = debrand_client_hint(
            "\"Chromium\";v=\"124\", \"Microsoft Edge\";v=\"124\", \"Not.A/Brand\";v=\"99\"",
        );
        assert!(!out.to_lowercase().contains("microsoft edge"));
        assert!(out.contains("\"Drift\""));
        assert!(out.contains("Not.A/Brand"));
        assert!(out.contains("\"Chromium\";v=\"124\""));
    }

    /// `navigator.userAgentData` returns a new object on every read, so an
    /// override on one instance silently never worked. The script has to act on
    /// the prototype.
    #[test]
    fn the_page_script_overrides_the_prototype_not_an_instance() {
        let script = brands_script();
        assert!(script.contains("NavigatorUAData.prototype"));
        assert!(!script.contains("navigator.userAgentData"));
        assert!(script.contains("\"Drift\""));
        assert!(script.contains("getHighEntropyValues"));
    }

    #[test]
    fn client_hint_rewrite_is_idempotent() {
        let once = debrand_client_hint("\"Chromium\";v=\"124\", \"Microsoft Edge\";v=\"124\"");
        assert_eq!(once, debrand_client_hint(&once));
    }
}
