(function () {
  try {
    if (window.top !== window) return;

    var TYPES = {
      'application/rss+xml': 'RSS',
      'application/atom+xml': 'Atom',
      'application/feed+json': 'JSON Feed',
      'application/json': 'JSON Feed'
    };

    var links = document.querySelectorAll('link[rel~="alternate"][href]');
    var feeds = [];
    var seen = {};

    for (var i = 0; i < links.length; i++) {
      var link = links[i];
      var type = (link.getAttribute('type') || '').toLowerCase().split(';')[0].trim();
      var kind = TYPES[type];
      // `rel="alternate"` without a feed type is the standard way to declare
      // a translation or a print stylesheet – not a feed, and picking those
      // up would offer people links to the page they are already on.
      if (!kind) continue;

      // `link.href` is already absolute: the DOM resolves it against the
      // document's base, which is exactly the resolution this would
      // otherwise have to reimplement in Rust without knowing about <base>.
      var href = link.href;
      if (!href || seen[href]) continue;
      // A page can put anything in an href, `javascript:` included. Nothing
      // here executes it – the panel's Open goes through `create_tab`, whose
      // navigation guard refuses the scheme – but offering it as a feed, or
      // copying it into somebody's reader, is not worth the doubt.
      if (href.lastIndexOf('http://', 0) !== 0 && href.lastIndexOf('https://', 0) !== 0) {
        continue;
      }
      seen[href] = true;

      feeds.push({
        url: href,
        title: (link.getAttribute('title') || '').trim() || kind
      });
      // A page declaring more than a handful is either a directory or
      // trying something; either way this is a menu, not a database.
      if (feeds.length >= 10) break;
    }

    // Nothing to say, nothing sent: the tab's old list is cleared by Rust as
    // the page loads, and a call from a page with no feeds was only a
    // Content-Security-Policy violation on strict sites.
    if (feeds.length === 0) return;
    window.__TAURI__.core.invoke('plugin:page-bridge|report_page_feeds', { feeds: feeds });
  } catch (e) { /* nothing here is worth disturbing the page over */ }
})();
