(function () {
  if (window.__driftLinkStatus) return;

  var bubble = null;
  var current = null;

  function ensureBubble() {
    if (!document.documentElement) return null;
    if (bubble && document.documentElement.contains(bubble)) return bubble;
    bubble = document.createElement('div');
    bubble.style.cssText =
      'all:initial;position:fixed;left:0;bottom:0;z-index:2147483647;' +
      'max-width:60vw;background:#fff;color:#222;' +
      'font:12px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;' +
      'padding:3px 8px;border-radius:0 4px 0 0;' +
      'box-shadow:0 -1px 4px rgba(0,0,0,.25);' +
      'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;' +
      'pointer-events:none;';
    document.documentElement.appendChild(bubble);
    return bubble;
  }

  function hide() {
    current = null;
    if (bubble && bubble.parentNode) bubble.parentNode.removeChild(bubble);
    bubble = null;
  }

  function linkFor(target) {
    var el = target && target.nodeType === 1 ? target : (target && target.parentElement);
    var a = el && el.closest ? el.closest('a[href]') : null;
    if (!a) return null;
    var href = a.getAttribute('href');
    if (!href || href.charAt(0) === '#') return null;
    var full = a.href;
    if (full && typeof full === 'object') {
      try { full = new URL(full.baseVal, location.href).href; } catch (e) { return null; }
    }
    if (typeof full !== 'string') return null;
    var scheme = (a.protocol || full.slice(0, full.indexOf(':') + 1)).toLowerCase();
    if (scheme && scheme !== 'http:' && scheme !== 'https:') return null;
    return full;
  }

  function readable(href) {
    try {
      return decodeURI(href);
    } catch (e) {
      return href;
    }
  }

  document.addEventListener('mouseover', function (e) {
    var href = linkFor(e.target);
    if (!href) return;
    if (href === current) return;
    current = href;
    var el = ensureBubble();
    if (el) el.textContent = readable(href);
  }, true);

  document.addEventListener('mouseout', function (e) {
    if (!current) return;
    var next = linkFor(e.relatedTarget);
    if (next === current) return;
    hide();
  }, true);

  window.addEventListener('scroll', hide, true);

  window.__driftLinkStatus = true;
})();
