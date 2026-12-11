(function () {
  if (window.__driftFind) return;

  var ranges = [];
  var current = -1;
  var badge = null;
  var labels = { of: 'of', none: 'No results' };
  var MAX_MATCHES = 2000;
  var painted = typeof Highlight === 'function' && window.CSS && CSS.highlights;
  var styled = false;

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
    var pageText = document.body.textContent || '';
    if (pageText.toLowerCase().indexOf(needle) === -1 && pageText.indexOf(query) === -1) {
      current = -1;
      highlightCurrent();
      return 0;
    }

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
        if (lower.length !== value.length) aligned = false;
        lowerJoined += lower;
      }
      var haystack = aligned ? lowerJoined : joined;
      var pin = aligned ? needle : query;
      var idx = haystack.indexOf(pin);
      while (idx !== -1 && ranges.length < MAX_MATCHES) {
        var end = idx + pin.length;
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

  var api = { search: search, next: next, prev: prev, clear: clearMarks };
  try {
    Object.defineProperty(window, "__driftFind", { value: api, writable: false, configurable: false });
  } catch (e) {
    try {
      window.__driftFind = api;
    } catch (e2) {
    }
  }
})();
