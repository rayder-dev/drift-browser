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
