
(function () {
  var SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, CODE: 1, PRE: 1, NAV: 1,
               HEADER: 1, FOOTER: 1, ASIDE: 1, TEXTAREA: 1, SVG: 1 };
  var LIMIT = 4000;

  function collect(root, out) {
    for (var node = root.firstChild; node && out.len < LIMIT; node = node.nextSibling) {
      if (node.nodeType === 3) {
        var t = (node.nodeValue || '').trim();
        if (t.length > 20) { out.parts.push(t); out.len += t.length; }
      } else if (node.nodeType === 1 && !SKIP[node.tagName]) {
        collect(node, out);
      }
    }
  }

  var out = { parts: [], len: 0 };
  // Prefer the article body when the page marks one: it is the text whose
  // language actually matters.
  var root = document.querySelector('article, main, [role="main"]') || document.body;
  if (root) { collect(root, out); }
  return JSON.stringify({
    lang: (document.documentElement && document.documentElement.lang) || '',
    text: out.parts.join(' ').slice(0, LIMIT)
  });
})()
