//! What this process was asked to open, read off its command line.
//!
//! Two things arrive this way, and they mean different things:
//!
//! * `--app=<url>` — a desktop shortcut made by "Open site as an app" (see
//!   `site_app`). The site gets a window of its own and the browser stays
//!   out of the way.
//! * a bare `<url>` — Windows handing this browser a link somebody clicked
//!   in another application, or an `.html` file they double-clicked. That is
//!   what `default_browser::register` promises the OS when it writes
//!   `"<exe>" "%1"` as the open command, and it has to be honoured or
//!   choosing this browser as the default silently drops every link.
//!
//! Parsing lives here, apart from both, because the same line has to be read
//! in two places: once at startup for a cold launch, and once in the
//! `single_instance` callback for every launch after that (where the second
//! process exits and hands its arguments to the one already running).

use crate::url_policy;

/// What a command line asked for.
#[derive(Debug, PartialEq)]
pub enum LaunchTarget {
    /// `--app=<url>`: open this site as its own window.
    SiteApp(String),
    /// A bare URL: open this page in a tab.
    Page(String),
}

/// Reads a launch target out of `args`, which is expected to include the
/// executable path first, exactly as `std::env::args` yields it.
///
/// Every URL is checked with `url_policy::is_navigable_from_outside` before
/// being returned. That matters more here than almost anywhere else: these
/// arguments come from outside the browser entirely — another application's
/// idea of a link, a shortcut file somebody planted — and the value ends up
/// being navigated to. A `file:` or `javascript:` argument is not a page
/// this browser opens.
///
/// The narrower predicate rather than plain `is_navigable`: that one also
/// admits `browser://`, this app's own internal-page sentinel. Correct for
/// the address bar and for session restore, wrong here — once this browser
/// is the default, any program on the machine can invoke it with an
/// argument, and none of them should be able to name `browser://settings`
/// (or `browser://hidden`) and have it open.
pub fn parse<I: IntoIterator<Item = String>>(args: I) -> Option<LaunchTarget> {
    let mut page: Option<String> = None;

    for arg in args.into_iter().skip(1) {
        if let Some(value) = arg.strip_prefix(crate::site_app::LAUNCH_FLAG) {
            let url = value.trim_matches('"');
            if url_policy::is_navigable_from_outside(url) {
                return Some(LaunchTarget::SiteApp(url.to_string()));
            }
            log::warn!("ignoring --app with an unsupported URL: {url}");
            continue;
        }
        if arg.starts_with('-') || page.is_some() {
            continue;
        }
        let candidate = arg.trim_matches('"');
        if url_policy::is_navigable_from_outside(candidate) {
            page = Some(candidate.to_string());
        } else {
            log::warn!("ignoring a command-line argument that is not a web address: {candidate}");
        }
    }

    page.map(LaunchTarget::Page)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(rest: &[&str]) -> Vec<String> {
        std::iter::once("C:\\Program Files\\Drift\\my-browser.exe".to_string())
            .chain(rest.iter().map(|s| s.to_string()))
            .collect()
    }

    /// What Windows runs when this browser is the default and somebody
    /// clicks a link somewhere else.
    #[test]
    fn a_bare_url_is_a_page_to_open() {
        assert_eq!(
            parse(args(&["https://example.com/a?b=1"])),
            Some(LaunchTarget::Page("https://example.com/a?b=1".into()))
        );
    }

    /// Some shells hand the argument through with its quotes still attached.
    #[test]
    fn quotes_around_an_argument_are_not_part_of_the_address() {
        assert_eq!(
            parse(args(&["\"https://example.com/\""])),
            Some(LaunchTarget::Page("https://example.com/".into()))
        );
    }

    #[test]
    fn a_site_app_shortcut_is_recognised_as_one() {
        assert_eq!(
            parse(args(&["--app=https://example.com/"])),
            Some(LaunchTarget::SiteApp("https://example.com/".into()))
        );
    }

    /// Both on one line is not a combination anything produces, but the
    /// answer has to be defined: the shortcut is the specific request.
    #[test]
    fn a_site_app_shortcut_wins_over_a_stray_url() {
        assert_eq!(
            parse(args(&["https://other.test/", "--app=https://example.com/"])),
            Some(LaunchTarget::SiteApp("https://example.com/".into()))
        );
    }

    /// The point of checking at all: these arrive from outside the browser
    /// and end up being navigated to.
    #[test]
    fn nothing_but_a_web_address_is_accepted() {
        for arg in [
            "file:///C:/Windows/win.ini",
            "javascript:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "C:\\Users\\me\\notes.txt",
            "not a url",
            "browser://settings",
            "browser://hidden",
            "about:blank",
        ] {
            assert_eq!(parse(args(&[arg])), None, "{arg} was accepted");
        }
        assert_eq!(parse(args(&["--app=javascript:alert(1)"])), None);
        assert_eq!(parse(args(&["--app=browser://settings"])), None);
    }

    #[test]
    fn flags_and_an_empty_line_ask_for_nothing() {
        assert_eq!(parse(args(&[])), None);
        assert_eq!(parse(args(&["--some-runtime-flag", "--another=1"])), None);
    }

    /// The first address wins; a second one is not a second window.
    #[test]
    fn only_the_first_address_is_taken() {
        assert_eq!(
            parse(args(&["https://first.test/", "https://second.test/"])),
            Some(LaunchTarget::Page("https://first.test/".into()))
        );
    }
}
