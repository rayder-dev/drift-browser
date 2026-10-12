/// Registered as a Tauri `initialization_script` on every tab webview (see
/// `commands::tabs::create_tab`), so it's present before the page's own
/// scripts run. Mirrors Chrome's bottom-left "status bubble" that appears
/// while hovering a link: shows the target URL, purely cosmetic, driven
/// entirely by DOM events inside the page itself — no IPC surface, nothing
/// for Rust or the chrome UI to know about.
pub const LINK_STATUS_SCRIPT: &str = r#"
(function () {
  if (window.__driftLinkStatus) return;

  var bubble = null;
  var current = null;

  function ensureBubble() {
    // This script runs at document-create time (before the real page has
    // necessarily parsed an <html> element) for *every* document WebView2
    // creates, including the transient about:blank placeholder that
    // precedes a real navigation – `document.documentElement` can genuinely
    // be null there. That placeholder is torn down and replaced before a
    // user could ever hover a link on it, so there's nothing to show;
    // bailing out here just means the next real mouseover (on the document
    // that actually replaces it, which gets its own fresh run of this
    // script) creates the bubble as normal.
    if (!document.documentElement) return null;
    if (bubble && document.documentElement.contains(bubble)) return bubble;
    bubble = document.createElement('div');
    // `all:initial` first: a page's own rules for `div` (fonts, flex,
    // margins) otherwise reach this and reshape it.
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
    var scheme = (a.protocol || '').toLowerCase();
    if (scheme && scheme !== 'http:' && scheme !== 'https:') return null;
    return a.href;
  }

  // The address as a person reads it: `/wiki/Москва`, not
  // `/wiki/%D0%9C%D0%BE%D1%81%D0%BA%D0%B2%D0%B0`. Escapes that would change
  // what the address means (`%2F`, `%3F`, `%23`...) are left alone by
  // `decodeURI`, and anything that does not decode is shown as it is.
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
"#;
