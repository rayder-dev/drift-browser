(function () {
  try {
    if (window.top !== window) return;

    var TYPES = {
      'application/rss+xml': 'RSS',
      'application/atom+xml': 'Atom',
      'application/feed+json': 'JSON Feed'
    };

    var links = document.querySelectorAll('link[rel~="alternate"][href]');
    var feeds = [];
    var seen = {};

    for (var i = 0; i < links.length; i++) {
      var link = links[i];
      var type = (link.getAttribute('type') || '').toLowerCase().split(';')[0].trim();
      var kind = TYPES[type];
      if (!kind) continue;

      var href = link.href;
      if (!href || seen[href]) continue;
      if (href.lastIndexOf('http://', 0) !== 0 && href.lastIndexOf('https://', 0) !== 0) {
        continue;
      }
      seen[href] = true;

      feeds.push({
        url: href,
        title: (link.getAttribute('title') || '').trim() || kind
      });
      if (feeds.length >= 10) break;
    }

    if (feeds.length === 0) return;
    window.__DRIFT__.core.invoke('plugin:page-bridge|report_page_feeds', { feeds: feeds });
  } catch (e) { }
})();
