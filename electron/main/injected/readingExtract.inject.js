(function () {
  var EXCLUDE_SELECTOR = "nav, aside, form, script, style, [role='navigation']";

  var wrappers = new Map();
  function wrapsPage(hit, totalParagraphs) {
    if (!wrappers.has(hit)) wrappers.set(hit, hit.querySelectorAll("p").length * 2 >= totalParagraphs);
    return wrappers.get(hit);
  }
  function excluded(el, totalParagraphs, content) {
    var hit = el.closest(EXCLUDE_SELECTOR);
    if (!hit) return false;
    if (content && hit.contains(content)) return false;
    return !wrapsPage(hit, totalParagraphs);
  }

  function imageSource(img) {
    var candidates = [img.currentSrc, img.getAttribute("src"), img.getAttribute("data-src"), img.getAttribute("data-original"), img.getAttribute("data-lazy-src")];
    var set = img.getAttribute("srcset") || img.getAttribute("data-srcset");
    if (set) candidates.push(set.split(",")[0].trim().split(/\s+/)[0]);
    for (var i = 0; i < candidates.length; i++) {
      if (candidates[i] && candidates[i].indexOf("data:") !== 0) return candidates[i];
    }
    return "";
  }

  function findContent() {
    var explicit = document.querySelector("article, [role='main'], main");
    var scores = new Map();
    var paragraphs = document.querySelectorAll("p");
    for (var i = 0; i < paragraphs.length; i++) {
      var p = paragraphs[i];
      if (excluded(p, paragraphs.length, null)) continue;
      var text = (p.innerText || "").trim();
      if (text.length < 20) continue;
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
    var MIN_SCORE = 80;
    if (explicit && bestScore >= MIN_SCORE && explicit.contains(best)) {
      return explicit;
    }
    if (best && bestScore >= MIN_SCORE) return best;
    if (explicit) return explicit;
    return document.body;
  }

  function getSelectionAncestor() {
    var sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    var container = sel.getRangeAt(0).commonAncestorContainer;
    var el = container.nodeType === 1 ? container : container.parentElement;
    return el || null;
  }

  var BLOCK_SELECTOR = "h1, h2, h3, h4, h5, h6, p, li, blockquote, pre, figcaption, dd, img";
  var TEXT_BLOCK_SELECTOR = "h1, h2, h3, h4, h5, h6, p, li, blockquote, pre, figcaption, dd";

  function collectBlockNodes(root) {
    if (root.matches && root.matches(BLOCK_SELECTOR)) return [root];
    return root.querySelectorAll(BLOCK_SELECTOR);
  }

  function extract() {
    var best = getSelectionAncestor() || findContent();
    var HEADING_LEVEL = { H1: 1, H2: 2, H3: 3, H4: 4, H5: 5, H6: 6 };
    var blocks = [];
    var nodes = collectBlockNodes(best);
    var totalParagraphs = document.querySelectorAll("p").length;
    for (var j = 0; j < nodes.length; j++) {
      var node = nodes[j];
      if (excluded(node, totalParagraphs, best)) continue;
      if (node.checkVisibility && !node.checkVisibility({ visibilityProperty: true })) continue;
      var tag = node.tagName;
      if (tag !== "IMG" && node !== best) {
        var outer = node.parentElement && node.parentElement.closest(TEXT_BLOCK_SELECTOR);
        if (outer && best.contains(outer)) continue;
      }
      if (tag === "IMG") {
        var placeholder = (node.currentSrc || node.getAttribute("src") || "").indexOf("data:") === 0;
        if (node.naturalWidth && node.naturalWidth < 48 && !placeholder) continue;
        var src = imageSource(node);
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

  var blocks = [];
  try {
    blocks = extract();
  } catch (e) {}

  window.__DRIFT__.core.invoke("plugin:page-bridge|reading_mode_extract", {
    title: document.title || "",
    siteName: location.hostname || "",
    blocks: blocks,
  }).catch(function () {});
})();