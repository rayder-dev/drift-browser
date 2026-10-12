(function () {
  var EXCLUDE_SELECTOR = "nav, aside, form, script, style, [role='navigation']";

  // Scores each paragraph's parent *and* grandparent (grandparent at half
  // weight), one pass over every <p> on the page, instead of the old
  // approach (score every <article>/<main>/<section>/<div> on the page by
  // re-querying *its* descendant <p>s each time). That was O(candidates ×
  // paragraphs-per-candidate) – on a real page with thousands of divs this
  // either froze the tab's JS thread long enough that the panel never got
  // its callback and sat on "Extracting article…" forever, or it
  // "succeeded" by picking whichever huge wrapping div (comments,
  // related-articles rail, footer and all) happened to contain the most
  // total paragraph text, which is readable in the sense that there's text
  // on screen but not in the sense of being the article. This stays
  // O(paragraphs) – crediting two ancestor levels instead of just one is
  // still one upward walk per paragraph, not a re-scan of the page.
  //
  // Only the immediate parent used to be credited, which landed on nothing
  // at all (falling through to a raw document.body dump) on pages that
  // wrap each paragraph in its own inner <div> before a shared outer
  // container – a portal/homepage layout with several short text blocks
  // (each a couple of paragraphs in their own box) is exactly that shape:
  // no single *parent* ever accumulates much text, even though a shared
  // *grandparent* two levels up clearly does.
  function findContent() {
    var explicit = document.querySelector("article, [role='main'], main");
    var scores = new Map();
    var paragraphs = document.querySelectorAll("p");
    for (var i = 0; i < paragraphs.length; i++) {
      var p = paragraphs[i];
      if (p.closest(EXCLUDE_SELECTOR)) continue;
      var text = (p.innerText || "").trim();
      if (text.length < 20) continue; // nav links, captions, boilerplate
      var parent = p.parentElement;
      if (!parent) continue;
      scores.set(parent, (scores.get(parent) || 0) + text.length);
      var grandparent = parent.parentElement;
      if (grandparent) {
        scores.set(grandparent, (scores.get(grandparent) || 0) + text.length * 0.5);
      }
    }
    var best = null;
    var bestScore = 0;
    scores.forEach(function (score, el) {
      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    });
    // Lenient on purpose: this only has to clear "clearly not boilerplate",
    // not "definitely the whole article" – the block-building pass below
    // still walks the winning candidate's own subtree and picks up
    // everything readable inside it either way.
    var MIN_SCORE = 80;
    // An explicit <article>/[role=main]/<main> wins whenever it actually
    // contains the winning paragraph cluster – it's a stronger signal than
    // the heuristic alone – but only if it does contain real body text
    // itself; a near-empty <main> that just wraps a totally different
    // high-scoring div elsewhere on the page is worse than the heuristic's
    // own pick.
    if (explicit && bestScore >= MIN_SCORE && explicit.contains(best)) {
      return explicit;
    }
    if (best && bestScore >= MIN_SCORE) return best;
    // Nothing cleared the bar – an explicit landmark is still a better bet
    // than a raw whole-page dump, even without much of a text-density
    // signal backing it.
    if (explicit) return explicit;
    return document.body;
  }

  // If the user selected some text on the page before opening/refreshing
  // reading mode, honor that as an explicit override of the auto-detected
  // article container – the heuristic above is a guess, and a guess that
  // picks the wrong div (or bails to a raw document.body dump) is exactly
  // when a manual selection is most useful. Falls through to findContent()
  // when there's no selection (the common case).
  function getSelectionAncestor() {
    var sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    var container = sel.getRangeAt(0).commonAncestorContainer;
    var el = container.nodeType === 1 ? container : container.parentElement;
    return el || null;
  }

  var BLOCK_SELECTOR = "h1, h2, h3, h4, h5, h6, p, li, blockquote, img";
  var TEXT_BLOCK_SELECTOR = "h1, h2, h3, h4, h5, h6, p, li, blockquote";

  // `Element.querySelectorAll` only ever matches *descendants* – never the
  // element it's called on. That's invisible for findContent()'s picks
  // (always a wrapping container, never a block itself), but a selection
  // confined to a single paragraph makes getSelectionAncestor() return
  // that very <p>, and `p.querySelectorAll(...)` then finds nothing inside
  // it, extraction reports zero blocks, and the panel says there's no
  // readable content – exactly backwards for a selection that plainly had
  // text in it.
  function collectBlockNodes(root) {
    if (root.matches && root.matches(BLOCK_SELECTOR)) return [root];
    return root.querySelectorAll(BLOCK_SELECTOR);
  }

  function extract() {
    var best = getSelectionAncestor() || findContent();
    var HEADING_LEVEL = { H1: 1, H2: 2, H3: 3, H4: 4, H5: 5, H6: 6 };
    var blocks = [];
    var nodes = collectBlockNodes(best);
    for (var j = 0; j < nodes.length; j++) {
      var node = nodes[j];
      if (node.closest(EXCLUDE_SELECTOR)) continue;
      // Not what the reader sees on the page, not in the article either:
      // hidden menus, collapsed sign-up forms, off-screen templates.
      if (node.checkVisibility && !node.checkVisibility({ visibilityProperty: true })) continue;
      var tag = node.tagName;
      // Text inside another text block is already part of that one:
      // `<li><p>…</p></li>` and `<blockquote><p>…</p></blockquote>`, the
      // usual markup for both, put every such paragraph in the panel twice.
      // Pictures are exempt -- `<p><img></p>` is how most of them are placed.
      if (tag !== "IMG" && node !== best) {
        var outer = node.parentElement && node.parentElement.closest(TEXT_BLOCK_SELECTOR);
        if (outer && best.contains(outer)) continue;
      }
      if (tag === "IMG") {
        // Tracking pixels and spacer images are not illustrations.
        if (node.naturalWidth && node.naturalWidth < 48) continue;
        var src = node.currentSrc || node.getAttribute("src") || node.getAttribute("data-src") || "";
        if (!src) continue;
        try {
          var resolved = new URL(src, location.href);
          if (resolved.protocol !== "http:" && resolved.protocol !== "https:") continue;
          blocks.push({ type: "image", src: resolved.href, alt: node.alt || "" });
        } catch (e) {}
        continue;
      }
      var text = (node.innerText || "").trim();
      if (!text) continue;
      if (HEADING_LEVEL[tag]) {
        blocks.push({ type: "heading", level: HEADING_LEVEL[tag], text: text });
      } else if (tag === "LI") {
        blocks.push({ type: "listItem", text: text });
      } else if (tag === "BLOCKQUOTE") {
        blocks.push({ type: "quote", text: text });
      } else {
        blocks.push({ type: "paragraph", text: text });
      }
    }
    return blocks;
  }

  // However extraction goes, the panel must hear back – an uncaught
  // exception here previously meant `invoke` never ran at all, leaving the
  // panel stuck showing "Extracting article…" with no way out short of
  // closing it. Reporting empty blocks on failure instead lets it fall
  // through to the panel's own "couldn't find readable content" message.
  var blocks = [];
  try {
    blocks = extract();
  } catch (e) {}

  window.__TAURI__.core.invoke("plugin:page-bridge|reading_mode_extract", {
    title: document.title || "",
    siteName: location.hostname || "",
    blocks: blocks,
  }).catch(function () {});
})();