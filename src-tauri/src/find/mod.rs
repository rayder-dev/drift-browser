/// Registered as a Tauri `initialization_script` on every tab webview (see
/// `commands::tabs::create_tab`), so it's present before the page's own
/// scripts run. Defines `window.__driftFind` with `search`/`next`/`prev`/
/// `clear`, driven entirely from Rust via `webview.eval` (see
/// `commands/find.rs`).
///
/// Match count/position is rendered by a small badge this script inserts
/// into the page itself (bottom-right, fixed position) rather than reported
/// back to the chrome UI, which keeps this script free of any IPC surface
/// of its own.
///
/// Note for anyone extending this: content webviews are *not* IPC-isolated.
/// `capabilities/plugin-tab.json` grants `core:default` to every `tab-*`
/// webview and `withGlobalTauri` exposes `window.__TAURI__`, so page JS can
/// reach `invoke` — `suspension::SUSPENSION_SCRIPT` and
/// `reader_mode::READING_EXTRACT_SCRIPT` both depend on exactly that. The
/// security model is therefore *not* "pages can't call commands"; it is
/// that every command reachable from a page derives the calling tab's
/// identity from the webview's own unspoofable label rather than from any
/// argument (see `suspension::tab_id_from_label`). Any new command must
/// follow that rule.
///
/// Matches are painted with the CSS Custom Highlight API (`CSS.highlights`),
/// not by rewriting the page. The first version wrapped every match in a
/// `<mark>` and merged the text back with `normalize()` afterwards: on a page
/// run by React, Vue or anything else that keeps references to its own text
/// nodes, that pulled the nodes out from under the framework, and the page's
/// next update failed or drew garbage. A highlight is a set of ranges the
/// engine paints over the text; the document is never touched.
pub const FIND_SCRIPT: &str = r#"
(function () {
  if (window.__driftFind) return;

  var ranges = [];
  var current = -1;
  var badge = null;
  // Replaced by the labels `commands/find.rs` passes with each search, in
  // the browser's interface language.
  var labels = { of: 'of', none: 'No results' };
  // Past this many, later matches are not counted: "N of 2000" should read
  // as "a lot" rather than an exact figure at that point anyway.
  var MAX_MATCHES = 2000;
  var painted = typeof Highlight === 'function' && window.CSS && CSS.highlights;
  var styled = false;

  // The colours, as a constructed stylesheet: a page whose CSP forbids
  // inline styles refuses a <style> element, and does not govern these.
  function ensureStyle() {
    if (styled || !painted) return;
    styled = true;
    try {
      var sheet = new CSSStyleSheet();
      sheet.replaceSync(
        '::highlight(drift-find){background-color:#ffe066;color:#000}' +
        '::highlight(drift-find-current){background-color:#ff9632;color:#000}'
      );
      document.adoptedStyleSheets = document.adoptedStyleSheets.concat([sheet]);
    } catch (e) {}
  }

  function ensureBadge() {
    // This script runs for every document WebView2 creates, including the
    // blank placeholder before a real navigation, where there is no
    // documentElement yet; the next call, on the real document, makes it.
    if (badge && document.documentElement && document.documentElement.contains(badge)) return badge;
    if (!document.documentElement) return null;
    badge = document.createElement('div');
    badge.style.cssText =
      'all:initial;position:fixed;bottom:16px;right:16px;z-index:2147483647;' +
      'background:#1f1f1f;color:#fff;font:12px -apple-system,Segoe UI,sans-serif;' +
      'padding:4px 10px;border-radius:6px;box-shadow:0 2px 8px rgba(0,0,0,.3);' +
      'pointer-events:none;';
    document.documentElement.appendChild(badge);
    return badge;
  }

  function clearMarks() {
    if (painted) {
      CSS.highlights.delete('drift-find');
      CSS.highlights.delete('drift-find-current');
    }
    ranges = [];
    current = -1;
    if (badge && badge.parentNode) badge.parentNode.removeChild(badge);
    badge = null;
  }

  // Text nobody can see is not a match: counting it made "3 of 10" on a page
  // showing three, and stepping onto one scrolled nowhere.
  function visible(el) {
    if (!el) return false;
    if (el.checkVisibility) return el.checkVisibility({ visibilityProperty: true });
    return el.getClientRects().length > 0;
  }

  var SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEXTAREA: 1, TITLE: 1, TEMPLATE: 1 };

  function highlightCurrent() {
    if (painted) {
      ensureStyle();
      CSS.highlights.set('drift-find', new Highlight(...ranges));
      var focus = current >= 0 ? new Highlight(ranges[current]) : new Highlight();
      focus.priority = 1;
      CSS.highlights.set('drift-find-current', focus);
    }
    if (current >= 0) {
      var range = ranges[current];
      var el = range.startContainer.parentElement;
      // The element first, which also scrolls any inner scroll box it sits
      // in; then the window, so the match itself (not the top of a long
      // paragraph) lands in the middle.
      if (el) el.scrollIntoView({ block: 'nearest' });
      var rect = range.getBoundingClientRect();
      if (rect.top < 0 || rect.bottom > window.innerHeight) {
        window.scrollBy(0, rect.top - window.innerHeight / 2);
      }
    }
    var badgeEl = ensureBadge();
    if (!badgeEl) return;
    badgeEl.textContent = ranges.length
      ? (current + 1) + ' ' + labels.of + ' ' + ranges.length
      : labels.none;
  }

  function search(query, text) {
    if (text && text.of && text.none) labels = text;
    clearMarks();
    if (!document.body || !query) return 0;
    var needle = query.toLowerCase();
    // Nothing to look for when the page's text, taken as one string, has no
    // such run: text split by tags is still contiguous here, so this never
    // rules out a match that the block search below would find.
    var pageText = document.body.textContent || '';
    if (pageText.toLowerCase().indexOf(needle) === -1 && pageText.indexOf(query) === -1) {
      current = -1;
      highlightCurrent();
      return 0;
    }

    // What is looked at per element, once per search: whether it is shown, and
    // which element is the block its text belongs to. A phrase is matched
    // across the text nodes of one block, so "hello <b>world</b>" is found by
    // "hello world"; it is never matched across two blocks (two paragraphs,
    // two table cells), which no reader would call one phrase.
    var blockCache = new Map();
    function blockOf(el) {
      var known = blockCache.get(el);
      if (known) return known;
      var d = '';
      try { d = getComputedStyle(el).display; } catch (e) {}
      var block = (d === 'inline' || d === 'contents') && el.parentElement
        ? blockOf(el.parentElement)
        : el;
      blockCache.set(el, block);
      return block;
    }
    var shownCache = new Map();
    function info(el) {
      var shown = shownCache.get(el);
      if (shown === undefined) {
        shown = visible(el);
        shownCache.set(el, shown);
      }
      return { shown: shown, block: blockOf(el) };
    }

    // The text nodes of the block being collected.
    var group = [];
    var groupBlock = null;

    function flush() {
      if (!group.length) return;
      var parts = group;
      group = [];
      groupBlock = null;
      var joined = '';
      var starts = [];
      var lowerJoined = '';
      var aligned = needle.length === query.length;
      for (var i = 0; i < parts.length; i++) {
        starts.push(joined.length);
        var value = parts[i].textContent;
        joined += value;
        var lower = value.toLowerCase();
        // Offsets found in the lowercased copy only line up with the original
        // while lowercasing keeps the length ('İ' does not): otherwise this
        // block is scanned case-sensitively rather than marked off by one.
        if (lower.length !== value.length) aligned = false;
        lowerJoined += lower;
      }
      var haystack = aligned ? lowerJoined : joined;
      var pin = aligned ? needle : query;
      var idx = haystack.indexOf(pin);
      while (idx !== -1 && ranges.length < MAX_MATCHES) {
        var end = idx + pin.length;
        // The node holding `idx`; the end belongs to the node it finishes
        // in, not the one that starts right after it.
        var a = 0;
        while (a + 1 < parts.length && starts[a + 1] <= idx) a++;
        var b = a;
        while (b + 1 < parts.length && starts[b + 1] < end) b++;
        var range = document.createRange();
        range.setStart(parts[a], idx - starts[a]);
        range.setEnd(parts[b], end - starts[b]);
        ranges.push(range);
        idx = haystack.indexOf(pin, end);
      }
    }

    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        var parent = node.parentElement;
        if (!parent || SKIP[parent.nodeName]) return NodeFilter.FILTER_REJECT;
        return info(parent).shown ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      },
    });

    var n;
    while ((n = walker.nextNode()) && ranges.length < MAX_MATCHES) {
      var block = info(n.parentElement).block;
      if (groupBlock !== null && block !== groupBlock) flush();
      groupBlock = block;
      group.push(n);
    }
    if (ranges.length < MAX_MATCHES) flush();

    current = ranges.length ? 0 : -1;
    highlightCurrent();
    return ranges.length;
  }

  function next() {
    if (!ranges.length) return;
    current = (current + 1) % ranges.length;
    highlightCurrent();
  }

  function prev() {
    if (!ranges.length) return;
    current = (current - 1 + ranges.length) % ranges.length;
    highlightCurrent();
  }

  window.__driftFind = { search: search, next: next, prev: prev, clear: clearMarks };
})();
"#;
