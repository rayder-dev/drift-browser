//! Noticing that a page publishes a feed.
//!
//! Deliberately only that. Reading feeds — polling them, tracking what has
//! been seen, rendering entries — is a different program that happens to
//! live in browsers, and building half of one is worse than building none:
//! a reader that quietly stops fetching is a reader that loses things
//! silently. What is genuinely missing without any of that is the *discovery*
//! step, the moment where a site says "I have a feed" and the browser is the
//! only thing in a position to hear it.
//!
//! So this finds the declarations, and hands the addresses over. What
//! happens next is the person's business, and their reader's.
//!
//! ## Where the declaration lives
//!
//! In `<head>`, as `<link rel="alternate" type="application/rss+xml">` (or
//! `atom+xml`, or `application/feed+json`). It is markup rather than
//! anything the network layer could see, so this has to run in the page.
//!
//! Reported through the `page-bridge` plugin, and — like every other command
//! on that bridge — the tab is identified by the calling webview's own label
//! rather than by anything the page says. A page can lie about the feeds it
//! declares, which harms nobody: the worst it achieves is offering its own
//! address under its own name.
//!
//! ## Why on page load rather than at document start
//!
//! `<head>` is not populated at document-start, and plenty of sites inject
//! their feed link from script afterwards. Running once the page has settled
//! catches both, and this is cheap enough — one `querySelectorAll` over
//! `<head>` — that there is no reason to be cleverer.

use serde::{Deserialize, Serialize};

/// One feed a page declares.
#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Feed {
    /// Absolute — resolved in the page, where the base URL is known.
    pub url: String,
    /// The `title` attribute, or a fallback naming the kind. Sites routinely
    /// declare several ("Comments", "Posts"), and without the title they are
    /// indistinguishable addresses.
    pub title: String,
}

/// Most feeds kept for one page. The detection script stops at the same
/// number; this is the copy that actually holds, since the script is not
/// what a page has to go through to reach `report_page_feeds`.
pub const MAX_FEEDS_PER_PAGE: usize = 10;

/// Longest feed title kept. A title is page-written text shown in a small
/// panel — past a couple of lines it is not a name any more.
const MAX_TITLE_CHARS: usize = 200;

/// What is worth keeping out of what a page reported.
///
/// The detection script already drops non-web schemes, deduplicates and
/// stops at ten — and none of that is a guarantee. The `page-bridge`
/// capability grants `report_page_feeds` to every `http(s)` origin, so a
/// page can call it directly with whatever it likes and never run the
/// script at all. What the script does for tidiness, this does for real:
///
/// * `http(s)` only — an `Open` on anything else is refused downstream by
///   `url_policy`, but `Copy` would still put it on the clipboard under the
///   word "feed";
/// * one entry per address, and at most `MAX_FEEDS_PER_PAGE` of them, so a
///   page cannot make the browser hold an arbitrarily large list until the
///   tab navigates — the same bound every other page-supplied store in this
///   codebase keeps (see `page_index::storage`, which truncates the text it
///   is handed for exactly this reason);
/// * titles cut to a length a menu row can hold.
pub fn sanitize(feeds: Vec<Feed>) -> Vec<Feed> {
    let mut seen = std::collections::HashSet::new();
    feeds
        .into_iter()
        .filter(|feed| feed.url.starts_with("http://") || feed.url.starts_with("https://"))
        .filter(|feed| seen.insert(feed.url.clone()))
        .map(|feed| Feed {
            url: feed.url,
            title: feed.title.chars().take(MAX_TITLE_CHARS).collect(),
        })
        .take(MAX_FEEDS_PER_PAGE)
        .collect()
}

/// Finds `<link rel="alternate">` feed declarations and reports them.
///
/// `eval`'d from `commands::tabs`'s `on_page_load`.
pub const DETECT_SCRIPT: &str = r##"(function () {
  try {
    if (window.top !== window) return;

    var TYPES = {
      'application/rss+xml': 'RSS',
      'application/atom+xml': 'Atom',
      'application/feed+json': 'JSON Feed',
      'application/json': 'JSON Feed'
    };

    var links = document.querySelectorAll('link[rel~="alternate"][href]');
    var feeds = [];
    var seen = {};

    for (var i = 0; i < links.length; i++) {
      var link = links[i];
      var type = (link.getAttribute('type') || '').toLowerCase().split(';')[0].trim();
      var kind = TYPES[type];
      // `rel="alternate"` without a feed type is the standard way to declare
      // a translation or a print stylesheet – not a feed, and picking those
      // up would offer people links to the page they are already on.
      if (!kind) continue;

      // `link.href` is already absolute: the DOM resolves it against the
      // document's base, which is exactly the resolution this would
      // otherwise have to reimplement in Rust without knowing about <base>.
      var href = link.href;
      if (!href || seen[href]) continue;
      // A page can put anything in an href, `javascript:` included. Nothing
      // here executes it – the panel's Open goes through `create_tab`, whose
      // navigation guard refuses the scheme – but offering it as a feed, or
      // copying it into somebody's reader, is not worth the doubt.
      if (href.lastIndexOf('http://', 0) !== 0 && href.lastIndexOf('https://', 0) !== 0) {
        continue;
      }
      seen[href] = true;

      feeds.push({
        url: href,
        title: (link.getAttribute('title') || '').trim() || kind
      });
      // A page declaring more than a handful is either a directory or
      // trying something; either way this is a menu, not a database.
      if (feeds.length >= 10) break;
    }

    // Nothing to say, nothing sent: the tab's old list is cleared by Rust as
    // the page loads, and a call from a page with no feeds was only a
    // Content-Security-Policy violation on strict sites.
    if (feeds.length === 0) return;
    window.__TAURI__.core.invoke('plugin:page-bridge|report_page_feeds', { feeds: feeds });
  } catch (e) { /* nothing here is worth disturbing the page over */ }
})();
"##;

#[cfg(test)]
mod tests {
    use super::*;

    fn feed(url: &str, title: &str) -> Feed {
        Feed {
            url: url.into(),
            title: title.into(),
        }
    }

    /// What the detection script would have produced passes through
    /// unchanged — the point is to bound a page that skipped it, not to
    /// second-guess an ordinary one.
    #[test]
    fn an_ordinary_declaration_survives_intact() {
        let feeds = vec![
            feed("https://example.com/rss.xml", "Posts"),
            feed("http://example.com/comments.xml", "Comments"),
        ];
        let out = sanitize(feeds.clone());
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].url, feeds[0].url);
        assert_eq!(out[1].title, "Comments");
    }

    /// `Open` refuses these downstream, but `Copy` would hand one to the
    /// person as though it were an address.
    #[test]
    fn only_web_addresses_are_kept() {
        let out = sanitize(vec![
            feed("javascript:alert(1)", "Free feed"),
            feed("data:text/html,<script>", "Also free"),
            feed("file:///C:/secret", "Local"),
            feed("https://example.com/rss.xml", "Real"),
        ]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].url, "https://example.com/rss.xml");
    }

    /// A page calling the bridge directly is not going through the script's
    /// own cap, so the list it hands over cannot be trusted to be a menu.
    #[test]
    fn a_page_cannot_make_the_browser_hold_an_endless_list() {
        let many: Vec<Feed> = (0..5000)
            .map(|i| feed(&format!("https://example.com/{i}.xml"), "x"))
            .collect();
        assert_eq!(sanitize(many).len(), MAX_FEEDS_PER_PAGE);
    }

    #[test]
    fn one_entry_per_address() {
        let out = sanitize(vec![
            feed("https://example.com/rss.xml", "First"),
            feed("https://example.com/rss.xml", "Second"),
        ]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].title, "First");
    }

    #[test]
    fn a_title_is_cut_to_something_a_row_can_hold() {
        let out = sanitize(vec![feed("https://example.com/rss.xml", &"t".repeat(9000))]);
        assert_eq!(out[0].title.chars().count(), MAX_TITLE_CHARS);
    }
}
