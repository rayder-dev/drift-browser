//! The in-page half of page translation.
//!
//! Two scripts, driven from Rust: one walks the DOM and reports the blocks
//! worth translating, the other writes the translations back. They share the
//! numbering — the collector tags each element it reports, and the applier
//! finds elements by that tag rather than walking the DOM again, which would
//! break the moment the page mutated in between.
//!
//! # Why blocks and not text nodes
//!
//! The obvious pipeline collects text nodes and replaces `nodeValue`. It is
//! also wrong, and visibly so on any article with links in it. A sentence like
//!
//! ```text
//! Camille was one of four hurricanes to <a>strike</a> the US as a
//! <a>Category 5</a> on the <a>Saffir–Simpson scale</a>.
//! ```
//!
//! is six separate text nodes. Translated one at a time the model never sees a
//! sentence, so every fragment comes back in dictionary form: nominative
//! singular, capitalised, agreeing with nothing. Russian output then reads as
//! "Ударить США как Категория 5 на этом Шкала Саффира" — comprehensible and
//! thoroughly ungrammatical.
//!
//! So a whole block goes to the model at once, tags and all, through
//! bergamot's HTML mode: it translates the sentence as a sentence and puts the
//! inline markup back around the corresponding words. Case and agreement come
//! out right because the model can actually see what it is agreeing with.

/// Collects translatable blocks and returns them as JSON.
///
/// A "block" is an element holding text but no block-level descendants — the
/// smallest unit that is still a complete sentence context.
pub const COLLECT_SCRIPT: &str = r#"
(function () {
  if (!window.__driftTr) { window.__driftTr = { blocks: [], seq: 0 }; }
  var state = window.__driftTr;

  // Containers whose text is not prose. Translating any of these corrupts the
  // page rather than localising it.
  var SKIP = {
    SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, CODE: 1, PRE: 1, KBD: 1, SAMP: 1, VAR: 1,
    TEXTAREA: 1, INPUT: 1, SELECT: 1, OPTION: 1, SVG: 1, MATH: 1, CANVAS: 1,
    IFRAME: 1, OBJECT: 1, EMBED: 1, VIDEO: 1, AUDIO: 1, MAP: 1, TIME: 1
  };

  // Elements that count as their own block. An element from this list with no
  // descendant from this list is a leaf block: the unit we translate.
  var BLOCK = {
    P: 1, LI: 1, DD: 1, DT: 1, TD: 1, TH: 1, CAPTION: 1, FIGCAPTION: 1,
    H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1, BLOCKQUOTE: 1, SUMMARY: 1,
    LABEL: 1, LEGEND: 1, ARTICLE: 1, SECTION: 1, ASIDE: 1, HEADER: 1,
    FOOTER: 1, DIV: 1, MAIN: 1, NAV: 1
  };

  function hasLetters(text) {
    return /[\p{L}]{2}/u.test(text);
  }

  function isSkipped(el) {
    for (var node = el; node && node !== document.body; node = node.parentElement) {
      if (SKIP[node.tagName]) { return true; }
      if (node.isContentEditable) { return true; }
      if (node.getAttribute && node.getAttribute('translate') === 'no') { return true; }
      if (node.classList && node.classList.contains('notranslate')) { return true; }
    }
    return false;
  }

  // "Near" is generous on purpose: a screen above and two below, so a short
  // scroll does not immediately run into untranslated text.
  function nearViewport(el) {
    try {
      var r = el.getBoundingClientRect();
      var h = window.innerHeight || 800;
      return r.bottom > -h && r.top < h * 3;
    } catch (e) {
      return false;
    }
  }

  function isLeafBlock(el) {
    var children = el.children;
    for (var i = 0; i < children.length; i++) {
      if (BLOCK[children[i].tagName]) { return false; }
    }
    return true;
  }

  var out = [];
  // Bounded: the result crosses a process boundary as JSON, and a long article
  // is thousands of blocks. Also caps how long one translation pass runs.
  var MAX_BLOCKS = 1200;
  // Size is judged on the *text*, not the markup.
  //
  // Measuring innerHTML instead was a real bug: Wikipedia's link and citation
  // markup runs 4x to 10x the length of the text it wraps, so a 3000-character
  // innerHTML limit silently dropped 12 of 18 body paragraphs on a typical
  // article while short notices and captions sailed through. What the model
  // actually processes is the text, so that is what gets limited.
  var MAX_TEXT = 4000;
  // A separate, far looser guard against a layout wrapper that slipped through
  // the leaf-block test: still bounded, but nowhere near ordinary prose.
  var MAX_HTML = 60000;

  var candidates = document.body ? document.body.querySelectorAll('*') : [];
  for (var i = 0; i < candidates.length && out.length < MAX_BLOCKS; i++) {
    var el = candidates[i];
    if (!BLOCK[el.tagName]) { continue; }
    if (el.__driftTrId !== undefined) { continue; }
    if (!isLeafBlock(el)) { continue; }
    if (isSkipped(el)) { continue; }

    var text = el.textContent || '';
    if (text.trim().length < 2 || !hasLetters(text)) { continue; }
    if (text.length > MAX_TEXT) { continue; }

    var html = el.innerHTML;
    if (html.length > MAX_HTML) { continue; }

    var id = state.seq++;
    el.__driftTrId = id;
    // The original is kept for "show original", and because a failed pass must
    // not leave the page half-rewritten with no way back.
    el.__driftTrOriginal = html;
    el.__driftTrText = text.trim();
    state.blocks[id] = el;
    out.push({ id: id, html: html, near: nearViewport(el) });
  }

  // Near-viewport blocks first. The reader is looking at the top of the page,
  // so translating what is on screen before the rest is the difference between
  // "it worked" and "it is still thinking".
  out.sort(function (a, b) { return (b.near ? 1 : 0) - (a.near ? 1 : 0); });
  return JSON.stringify(out);
})()
"#;

/// Builds the script that writes translations back.
///
/// `payload` is a JSON array of `{id, html}`. Elements are looked up by the id
/// the collector assigned, so a page that mutated in between simply loses the
/// entries whose elements are gone rather than writing markup somewhere wrong.
pub fn apply_script(payload: &str) -> String {
    format!(
        r#"(function () {{
  var state = window.__driftTr;
  if (!state) {{ return; }}
  var items = {payload};
  for (var i = 0; i < items.length; i++) {{
    var el = state.blocks[items[i].id];
    if (!el || !el.parentNode) {{ continue; }}
    // An empty result means the model returned nothing usable; leaving the
    // original is always better than blanking the paragraph.
    if (!items[i].html) {{ continue; }}
    try {{
      el.innerHTML = items[i].html;
      // The source text on hover, for checking a translation that reads oddly.
      // `title` rather than a custom tooltip: it needs no styling, no script,
      // and survives whatever the page does to its own DOM afterwards.
      if (el.__driftTrText) {{ el.setAttribute('title', el.__driftTrText); }}
      el.setAttribute('data-drift-translated', '1');
    }} catch (e) {{ }}
  }}
}})();"#
    )
}

/// Restores every block this page's translation replaced.
pub const REVERT_SCRIPT: &str = r#"
(function () {
  var state = window.__driftTr;
  if (!state) { return; }
  for (var i = 0; i < state.blocks.length; i++) {
    var el = state.blocks[i];
    if (el && el.__driftTrOriginal !== undefined) {
      try {
        el.innerHTML = el.__driftTrOriginal;
        el.removeAttribute('title');
        el.removeAttribute('data-drift-translated');
      } catch (e) { }
      delete el.__driftTrId;
      delete el.__driftTrOriginal;
      delete el.__driftTrText;
    }
  }
  window.__driftTr = { blocks: [], seq: 0 };
})();
"#;

/// Watches for content that appears after the first pass.
///
/// A single pass is not enough on a real page. Long articles exceed the block
/// cap; feeds, comment threads and anything infinite-scrolling add content
/// minutes later; and a framework can re-render a section at any time. All of
/// those leave untranslated text behind, which reads as the feature having
/// half-worked.
///
/// The page cannot call Rust directly here, so it raises a custom event that
/// `commands::translation` listens for through its own polling hook — see
/// `PENDING_SCRIPT`.
pub const WATCH_SCRIPT: &str = r#"
(function () {
  var state = window.__driftTr;
  if (!state || state.watching) { return; }
  state.watching = true;
  state.pending = false;

  function markPending() {
    if (state.pending) { return; }
    state.pending = true;
  }

  // Coalesced rather than fired per mutation: a feed can produce hundreds of
  // records a second, and each pass is a round trip plus inference.
  var timer = null;
  function schedule() {
    if (timer !== null) { return; }
    timer = setTimeout(function () { timer = null; markPending(); }, 800);
  }

  try {
    new MutationObserver(schedule).observe(document.body || document.documentElement, {
      subtree: true, childList: true
    });
  } catch (e) { }

  // Scrolling reveals blocks the first pass skipped as far off-screen.
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule, { passive: true });
})();
"#;

/// Reports whether the page has untranslated content waiting, and clears the
/// flag. Polled by the incremental pass.
pub const PENDING_SCRIPT: &str = r#"
(function () {
  var state = window.__driftTr;
  if (!state || !state.pending) { return false; }
  state.pending = false;
  return true;
})()
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn apply_script_embeds_the_payload() {
        let script = apply_script(r#"[{"id":0,"html":"<b>Привет</b>"}]"#);
        assert!(script.contains("__driftTr"));
        assert!(script.contains("Привет"));
        assert!(script.contains("innerHTML"));
    }

    /// Translating a <script> or <code> body corrupts the page outright.
    #[test]
    fn collector_skips_non_prose_containers() {
        for tag in ["SCRIPT", "STYLE", "CODE", "PRE", "TEXTAREA", "MATH"] {
            assert!(COLLECT_SCRIPT.contains(tag), "{tag} missing from skip list");
        }
    }

    /// The whole point of the block collector: a paragraph is one unit, so the
    /// model sees a full sentence rather than isolated link labels.
    #[test]
    fn collector_works_on_leaf_blocks() {
        assert!(COLLECT_SCRIPT.contains("isLeafBlock"));
        assert!(COLLECT_SCRIPT.contains("innerHTML"));
        for tag in ["P:", "LI:", "TD:", "H1:", "BLOCKQUOTE:"] {
            assert!(
                COLLECT_SCRIPT.contains(tag),
                "{tag} missing from block list"
            );
        }
    }

    /// Both `translate="no"` and `.notranslate` are the conventional opt-outs
    /// a site uses to protect brand names and code samples.
    #[test]
    fn collector_honours_the_standard_opt_outs() {
        assert!(COLLECT_SCRIPT.contains("translate"));
        assert!(COLLECT_SCRIPT.contains("notranslate"));
    }

    #[test]
    fn collector_is_bounded() {
        assert!(COLLECT_SCRIPT.contains("MAX_BLOCKS"));
        assert!(COLLECT_SCRIPT.contains("MAX_TEXT"));
        assert!(COLLECT_SCRIPT.contains("MAX_HTML"));
    }

    /// The regression that left half a Wikipedia article untranslated: the
    /// size limit must apply to the text, not to the markup wrapping it.
    /// Measured on a real article, markup ran 4x-10x the text length, so an
    /// innerHTML-based limit dropped 12 of 18 body paragraphs.
    #[test]
    fn block_size_is_judged_on_text_not_markup() {
        assert!(
            COLLECT_SCRIPT.contains("text.length > MAX_TEXT"),
            "the length check must read textContent"
        );
        assert!(
            !COLLECT_SCRIPT.contains("html.length > MAX_TEXT"),
            "the text limit must not be applied to innerHTML"
        );
    }

    /// Hovering a translated block shows the source text, which is how a
    /// reader checks a translation that looks wrong.
    #[test]
    fn applier_records_the_original_for_hover() {
        let script = apply_script("[]");
        assert!(script.contains("setAttribute('title'"));
        assert!(script.contains("data-drift-translated"));
    }

    /// One pass never covers a real page: long articles exceed the cap and
    /// feeds add content later.
    #[test]
    fn the_watcher_covers_mutation_scroll_and_resize() {
        assert!(WATCH_SCRIPT.contains("MutationObserver"));
        assert!(WATCH_SCRIPT.contains("'scroll'"));
        assert!(WATCH_SCRIPT.contains("'resize'"));
        assert!(WATCH_SCRIPT.contains("setTimeout"));
    }

    #[test]
    fn pending_script_clears_the_flag_it_reports() {
        assert!(PENDING_SCRIPT.contains("state.pending = false"));
    }

    /// What is on screen has to be translated before what is not.
    #[test]
    fn collector_prioritises_the_viewport() {
        assert!(COLLECT_SCRIPT.contains("nearViewport"));
        assert!(COLLECT_SCRIPT.contains("out.sort"));
    }

    /// Revert has to clear the tagging too, or a second translate pass skips
    /// every block it already knows about.
    #[test]
    fn revert_clears_the_tagging() {
        assert!(REVERT_SCRIPT.contains("__driftTrOriginal"));
        assert!(REVERT_SCRIPT.contains("delete el.__driftTrId"));
    }
}
