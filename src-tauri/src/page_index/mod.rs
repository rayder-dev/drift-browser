//! Finding a page again by something it said.
//!
//! History search matches the title and the URL, which answers "what was
//! that site called" and nothing else. The question people actually have is
//! "where did I read that thing about X" — and X is almost never in the
//! title. This keeps a small amount of each page's visible text so that
//! question has an answer.
//!
//! ## Off by default, and why that is not timidity
//!
//! Everything else the browser stores about browsing is a *reference*: a
//! URL, a title, a timestamp. This stores the content. Someone who has
//! accepted that their history file lists the pages they visited has not
//! thereby accepted that it contains the text of their bank statement, their
//! medical results, or a private document. That is a different promise, so
//! it is asked for separately (`settings.index_page_text`) and starts off.
//!
//! Incognito tabs are excluded outright — the whole point of one is that it
//! leaves nothing behind, and an index that captured them would be the
//! largest thing it left.
//!
//! ## Bounded on purpose
//!
//! Two limits, both cheap and both load-bearing:
//!
//! * `MAX_TEXT_CHARS` per page. The opening few thousand characters carry
//!   the title, the summary, and the beginning of the argument — which is
//!   where a half-remembered phrase almost always comes from. Keeping whole
//!   pages would multiply the file by ten to catch the tail of long
//!   articles.
//! * `MAX_PAGES` entries, oldest dropped first. Together these bound the
//!   file at a few megabytes, which is the difference between something that
//!   can be read and rewritten as JSON and something that needs a database.
//!
//! Both are the honest limits of a simple design. A search that finds
//! nothing in a page's tail is a worse outcome than one that finds it, and
//! this accepts that in exchange for not carrying an index engine.
//!
//! ## Substring, not tokens
//!
//! The search is a case-insensitive substring scan over stored text. With
//! `MAX_PAGES` entries of `MAX_TEXT_CHARS` that is a few megabytes to walk —
//! microseconds, and it runs on a blocking thread anyway. An inverted index
//! would be faster and would also need stemming, tokenisation and a schema
//! to maintain, for a corpus this size. It can be added the day the corpus
//! justifies it; the storage format does not stand in the way.

pub mod storage;

/// Collects a page's visible text and hands it to `index_page_text`.
///
/// `eval`'d from `commands::tabs`'s `on_page_load` rather than registered as
/// an `initialization_script`, because it must run *after* the page has
/// rendered something — at document-start there is no text yet.
///
/// Three deliberate restrictions:
///
/// * **Top frame only.** An iframe's text belongs to the embedded document,
///   not the page the person was reading, and indexing every ad frame's
///   contents would fill the index with things nobody looked at.
/// * **Deferred to idle.** Reading `innerText` forces a layout, which is the
///   one thing not to do while a page is still settling. `requestIdleCallback`
///   waits for the browser to have nothing better to do.
/// * **Capped before it crosses the bridge.** Truncating here rather than in
///   Rust keeps a 5MB document from being serialised through the IPC channel
///   to be thrown away on the other side.
pub const EXTRACT_SCRIPT: &str = r##"(function () {
  try {
    if (window.top !== window) return;
    if (!document.body) return;

    var MAX = 8000;

    function send() {
      try {
        // `innerText` and not `textContent`: it respects visibility, so
        // navigation menus that are collapsed, and the contents of
        // `display: none` templates, don't become searchable text the
        // person never saw.
        var text = (document.body.innerText || '').replace(/\s+/g, ' ').trim();
        if (text.length > MAX) text = text.slice(0, MAX);
        if (text.length < 40) return; // a page with no prose has nothing to find
        // `url` is not sent: the Rust side re-derives it from the calling
        // tab's own address rather than trusting whatever this script sends,
        // since a page invoking this command directly (bypassing this
        // script entirely) could otherwise name any URL it liked and poison
        // the history search index under it.
        window.__TAURI__.core.invoke('plugin:page-bridge|index_page_text', {
          title: document.title || '',
          text: text
        });
      } catch (e) { /* nothing here is worth disturbing the page over */ }
    }

    if (window.requestIdleCallback) {
      window.requestIdleCallback(send, { timeout: 4000 });
    } else {
      setTimeout(send, 1200);
    }
  } catch (e) { /* as above */ }
})();
"##;
