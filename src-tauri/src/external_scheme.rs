//! Which programs a page may start through a link's scheme.
//!
//! A page can point a link, a frame or a redirect at any scheme the system has
//! a handler for -- `ms-msdt:`, `search-ms:`, `ms-officecmd:`, `steam:`, a
//! company's own. The tab's navigation filter (`commands::tabs`) refuses those
//! for the top-level document, but a *frame* is not that document, and the
//! engine's answer for a scheme it does not know is its own "open this
//! application?" box followed by the system's launcher. One careless click is
//! then enough to hand attacker-chosen arguments to whatever program owns the
//! scheme -- the shape of the 2022 Windows support-tool exploit.
//!
//! This answers for the browser instead, before the engine asks anyone:
//! nothing is launched, except a mail, phone or magnet link the person
//! clicked themselves. That is the whole of what a browser is expected to hand
//! to another program from a web page. A magnet link names a download for the
//! person's torrent client and carries no command line, which is what makes it
//! different from the schemes above; the engine still asks "open this
//! application?" before the client starts.

/// Whether a link with this scheme may start another program.
///
/// `user_initiated` is the engine's own report that a click or key press
/// caused it, not something the page says about itself.
pub fn allows(scheme: &str, user_initiated: bool) -> bool {
    user_initiated && matches!(scheme.to_ascii_lowercase().as_str(), "mailto" | "tel" | "magnet")
}

/// Schemes the tab's navigation filter lets reach the engine's external-link
/// handling, where `allows` decides. Everything else is refused before that.
pub fn reaches_launcher(scheme: &str) -> bool {
    matches!(scheme.to_ascii_lowercase().as_str(), "mailto" | "tel" | "magnet")
}

/// The scheme of `uri`, lower-cased -- the text before the first `:`.
#[cfg(any(windows, test))]
fn scheme_of(uri: &str) -> String {
    uri.split(':').next().unwrap_or("").trim().to_ascii_lowercase()
}

#[cfg(windows)]
pub fn install(webview2: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2) {
    use webview2_com::take_pwstr;
    use webview2_com::LaunchingExternalUriSchemeEventHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_18;
    use windows::core::{Interface, PWSTR};

    let Ok(webview2_18) = webview2.cast::<ICoreWebView2_18>() else {
        return;
    };
    let handler = LaunchingExternalUriSchemeEventHandler::create(Box::new(|_sender, args| {
        let Some(args) = args else { return Ok(()) };
        let mut uri = PWSTR::null();
        let scheme = if unsafe { args.Uri(&mut uri) }.is_ok() {
            scheme_of(&take_pwstr(uri))
        } else {
            String::new()
        };
        let mut initiated = windows::core::BOOL(0);
        let _ = unsafe { args.IsUserInitiated(&mut initiated) };
        if !allows(&scheme, initiated.as_bool()) {
            log::info!("refused to start a program for a {scheme}: link");
            let _ = unsafe { args.SetCancel(true) };
        }
        Ok(())
    }));
    let mut token = 0i64;
    let _ = unsafe { webview2_18.add_LaunchingExternalUriScheme(&handler, &mut token) };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_clicked_mail_phone_or_magnet_link_may_start_a_program() {
        assert!(allows("mailto", true));
        assert!(allows("MAILTO", true));
        assert!(allows("tel", true));
        assert!(allows("magnet", true));
        assert!(allows("MAGNET", true));
        // Not without a click, whatever the scheme.
        assert!(!allows("mailto", false));
        assert!(!allows("tel", false));
        assert!(!allows("magnet", false));
    }

    #[test]
    fn the_navigation_filter_passes_exactly_what_allows_can_accept() {
        for scheme in ["mailto", "tel", "magnet", "MAGNET"] {
            assert!(reaches_launcher(scheme));
        }
        for scheme in ["ms-msdt", "search-ms", "steam", "file", "javascript", "data", "magnet2", ""] {
            assert!(!reaches_launcher(scheme), "{scheme} reached the launcher");
        }
    }

    #[test]
    fn everything_else_is_refused_even_when_clicked() {
        for scheme in ["ms-msdt", "search-ms", "ms-officecmd", "steam", "file", "ssh", "", "mailto2"] {
            assert!(!allows(scheme, true), "{scheme} was allowed");
        }
    }

    #[test]
    fn the_scheme_is_read_off_the_front_of_the_address() {
        assert_eq!(scheme_of("MS-MSDT:?id=x"), "ms-msdt");
        assert_eq!(scheme_of("mailto:a@b.test"), "mailto");
        assert_eq!(scheme_of("no scheme here"), "no scheme here");
    }
}
