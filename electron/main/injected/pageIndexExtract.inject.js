(function () {
  try {
    if (window.top !== window) return;
    if (!document.body) return;

    var MAX = 8000;

    function send() {
      try {
        var text = (document.body.innerText || '').replace(/\s+/g, ' ').trim();
        if (text.length > MAX) text = text.slice(0, MAX);
        if (text.length < 40) return;
        window.__DRIFT__.core.invoke('plugin:page-bridge|index_page_text', {
          title: document.title || '',
          text: text
        });
      } catch (e) { }
    }

    if (window.requestIdleCallback) {
      window.requestIdleCallback(send, { timeout: 4000 });
    } else {
      setTimeout(send, 1200);
    }
  } catch (e) { }
})();
