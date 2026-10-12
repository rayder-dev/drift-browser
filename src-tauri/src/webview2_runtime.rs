//! What the installed WebView2 runtime is capable of.
//!
//! Almost everything this browser asks of WebView2 either works or fails
//! visibly. Private browsing is the exception, and that is why this module
//! exists.
//!
//! wry sets private mode through `ICoreWebView2ControllerOptions`, which it
//! reaches by casting the environment to `ICoreWebView2Environment10`. That
//! cast is fallible, and the fallback is not "no incognito" — it is an
//! ordinary controller:
//!
//! ```text
//! if let Ok(env10) = env.cast::<ICoreWebView2Environment10>() {
//!     controller_opts.SetIsInPrivateModeEnabled(incognito)?;
//!     env10.CreateCoreWebView2ControllerWithOptions(..)?
//! } else {
//!     env.CreateCoreWebView2Controller(hwnd, &handler)?   // flag dropped
//! }
//! ```
//!
//! On a runtime older than that interface, an incognito tab is therefore a
//! perfectly normal tab. The browser's own half of incognito still holds —
//! nothing is written to history, bookmarks or the permission store — but
//! WebView2's half does not, so cookies, cache and local storage go to the
//! shared profile directory. The window says private and is not, which is
//! the worst possible failure for this particular feature: a user relies on
//! it precisely when being wrong about it matters.
//!
//! So the capability is checked before an incognito tab is opened, and the
//! answer is a refusal with a reason rather than a window that lies.
//!
//! Most installs are on Evergreen and auto-update, so this is a tail case.
//! It is a *silent* tail case, which is what makes it worth a gate.

/// First runtime carrying `ICoreWebView2Environment10`, and therefore the
/// first that can honour a per-controller private-mode flag.
#[cfg(windows)]
const MIN_PRIVATE_MODE_RUNTIME: &str = "1.0.1661.34";

/// The installed Evergreen runtime's version, or `None` if it cannot be
/// determined (which, in practice, means no runtime is installed — though
/// the app would not have got this far).
#[cfg(windows)]
pub fn installed_version() -> Option<String> {
    use webview2_com::take_pwstr;
    use webview2_com::Microsoft::Web::WebView2::Win32::GetAvailableCoreWebView2BrowserVersionString;
    use windows::core::{PCWSTR, PWSTR};

    let mut version = PWSTR::null();
    unsafe { GetAvailableCoreWebView2BrowserVersionString(PCWSTR::null(), &mut version) }.ok()?;
    let version = take_pwstr(version);
    (!version.is_empty()).then_some(version)
}

/// Whether the installed runtime can actually isolate an incognito webview.
///
/// Version comparison goes through `CompareBrowserVersions` rather than
/// parsing the string here: the runtime's own comparison is the one that
/// matches how these versions are ordered, and it already handles the
/// channel suffix a non-stable runtime carries.
#[cfg(windows)]
pub fn supports_private_mode() -> bool {
    use webview2_com::Microsoft::Web::WebView2::Win32::CompareBrowserVersions;
    use windows::core::HSTRING;

    let Some(installed) = installed_version() else {
        log::warn!(
            "could not read the WebView2 runtime version; \
             assuming private browsing is supported"
        );
        return true;
    };

    let installed_h = HSTRING::from(installed.as_str());
    let minimum_h = HSTRING::from(MIN_PRIVATE_MODE_RUNTIME);
    let mut result = 0i32;
    if unsafe {
        CompareBrowserVersions(
            windows::core::PCWSTR(installed_h.as_ptr()),
            windows::core::PCWSTR(minimum_h.as_ptr()),
            &mut result,
        )
    }
    .is_err()
    {
        log::warn!("could not compare WebView2 runtime versions; assuming supported");
        return true;
    }
    let ok = result >= 0;
    if !ok {
        log::warn!(
            "WebView2 runtime {installed} predates {MIN_PRIVATE_MODE_RUNTIME}; \
             private browsing cannot be isolated"
        );
    }
    ok
}

/// Non-Windows builds do not go through wry's WebView2 path at all.
#[cfg(not(windows))]
pub fn supports_private_mode() -> bool {
    true
}

/// The message shown when an incognito window is refused, so the reason
/// names the fix rather than the symptom.
pub const PRIVATE_MODE_UNAVAILABLE: &str =
    "Private browsing needs a newer browser engine. Update the web components of \
     Windows and restart Drift – until then a private window could not keep cookies \
     and cache separate from your normal browsing.";
