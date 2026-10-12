(function () {
  try {
    if (window.top !== window) return;
    if (!document.body) return;

    var MAX = 8000;

    function send() {
      try {
        // `innerText` and not `textContent`: it respects visibility, so
        // navigation menus that are collapsed, and the contents of
        // `display: none` templates, don't become searchable text the
        // person never saw.
        var text = (document.body.innerText || '').replace(/\s+/g, ' ').trim();
        if (text.length > MAX) text = text.slice(0, MAX);
        if (text.length < 40) return; // a page with no prose has nothing to find
        // `url` is not sent: the Rust side re-derives it from the calling
        // tab's own address rather than trusting whatever this script sends,
        // since a page invoking this command directly (bypassing this
        // script entirely) could otherwise name any URL it liked and poison
        // the history search index under it.
        window.__TAURI__.core.invoke('plugin:page-bridge|index_page_text', {
          title: document.title || '',
          text: text
        });
      } catch (e) { /* nothing here is worth disturbing the page over */ }
    }

    if (window.requestIdleCallback) {
      window.requestIdleCallback(send, { timeout: 4000 });
    } else {
      setTimeout(send, 1200);
    }
  } catch (e) { /* as above */ }
})();
