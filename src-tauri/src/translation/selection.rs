//! Selection translation: select text, get a bubble with the translation.
//!
//! The bubble is built in the page rather than in an overlay window. An
//! overlay would have to be positioned from coordinates the chrome does not
//! have (the selection lives in the tab's own webview, in its own scroll
//! space), and would not move when the page scrolls. Drawing it next to the
//! selection, in the same document, makes both problems disappear.
//!
//! Everything here is namespaced under `__driftSel` and removed on the next
//! click, so the page is left exactly as it was found.

/// Installed once per tab at document-start.
///
/// Reports a selection to Rust through the page bridge, then waits to be
/// handed the translation. It deliberately does no translation itself and
/// holds no model — it is a button and a bubble, nothing more.
pub const SELECTION_SCRIPT: &str = r#"
(function () {
  if (window.__driftSel) { return; }
  var S = { button: null, bubble: null, text: '', enabled: true };
  window.__driftSel = S;

  // Drift's own accent and surfaces, light or dark with the system, until
  // the browser answers a first request: its reply carries the theme's
  // actual colours (`palette`), which then replace these for this page --
  // the bubble drawn in whatever theme, preset or custom colours are on.
  var DARK = !(window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches);
  var ACCENT = DARK ? '#8aa0f8' : '#3454d1';
  var BG = DARK ? '#26282e' : '#ffffff';
  var FG = DARK ? '#ecedef' : '#1b1e24';
  var BORDER = DARK ? '#3a3d45' : '#d9dde3';

  // Relative luminance of a `#rgb`/`#rrggbb` colour, or null for anything
  // else (rgb(), names): only used to pick the shadow strength.
  function isDarkColour(c) {
    var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c || '');
    if (!m) { return null; }
    var h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
    var r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) < 128;
  }

  function adoptPalette(p) {
    if (!p || !p.bgPanel || !p.text || !p.accent) { return; }
    BG = p.bgPanel; FG = p.text; ACCENT = p.accent; BORDER = p.border || BORDER;
    var dark = isDarkColour(BG);
    if (dark !== null) { DARK = dark; }
  }
  // Only for the two words shown before the browser has answered; after
  // that the reply says which interface language to use.
  var RU = /^ru/i.test(navigator.language || '');

  function remove(node) {
    if (node && node.parentNode) { node.parentNode.removeChild(node); }
  }

  function clear() {
    remove(S.button); S.button = null;
    remove(S.bubble); S.bubble = null;
  }

  function baseStyle(el) {
    // `all: initial` first: the page's own CSS would otherwise inherit into
    // this and can make it invisible, enormous, or positioned somewhere else.
    el.style.cssText =
      'all: initial; position: absolute; z-index: 2147483647;' +
      'font: 13px/1.45 -apple-system, Segoe UI, Roboto, sans-serif;' +
      'background: ' + BG + '; color: ' + FG + '; border: 1px solid ' + BORDER + ';' +
      'border-radius: 10px; box-shadow: 0 8px 28px rgba(0,0,0,' + (DARK ? '.45' : '.16') + ');';
  }

  function showButton(rect, text) {
    clear();
    var b = document.createElement('div');
    baseStyle(b);
    b.style.padding = '5px 9px';
    b.style.cursor = 'pointer';
    b.style.color = ACCENT;
    b.textContent = RU ? 'Перевести' : 'Translate';
    b.style.left = (window.scrollX + rect.left) + 'px';
    b.style.top = (window.scrollY + rect.bottom + 6) + 'px';
    b.addEventListener('mousedown', function (e) {
      // mousedown, not click: a click would first collapse the selection.
      e.preventDefault();
      e.stopPropagation();
      request(text, rect);
    });
    (document.body || document.documentElement).appendChild(b);
    S.button = b;
  }

  // "Russian", "English" in the reader's interface language, capitalised –
  // `Intl.DisplayNames` gives Russian names in lower case.
  function langName(code, ui) {
    try {
      var n = new Intl.DisplayNames([ui], { type: 'language' }).of(code) || code;
      return n.charAt(0).toUpperCase() + n.slice(1);
    } catch (e) { return code; }
  }

  // `heading` is the direction ("Russian → English"): without it the bubble
  // showed a bare string and gave no way to tell what had been detected, or
  // why a phrase came back unchanged.
  function showBubble(rect, content, muted, heading) {
    clear();
    var d = document.createElement('div');
    baseStyle(d);
    d.style.padding = '9px 11px';
    d.style.maxWidth = Math.min(460, Math.max(240, rect.width * 1.2)) + 'px';
    d.style.whiteSpace = 'pre-wrap';
    if (heading) {
      var h = document.createElement('div');
      h.style.cssText = 'all: initial; display: block; margin-bottom: 5px;' +
        'font: 600 11px/1.3 -apple-system, Segoe UI, Roboto, sans-serif;' +
        'color: ' + ACCENT + '; letter-spacing: .02em;';
      h.textContent = heading;
      d.appendChild(h);
    }
    var body = document.createElement('div');
    body.style.cssText = 'all: initial; display: block; white-space: pre-wrap;' +
      'font: 13px/1.45 -apple-system, Segoe UI, Roboto, sans-serif; color: ' + FG + ';';
    if (muted) { body.style.opacity = '0.75'; }
    body.textContent = content;
    d.appendChild(body);
    d.style.left = (window.scrollX + rect.left) + 'px';
    d.style.top = (window.scrollY + rect.bottom + 6) + 'px';
    // Clicks inside must not dismiss it, or the text cannot be selected.
    d.addEventListener('mousedown', function (e) { e.stopPropagation(); });
    (document.body || document.documentElement).appendChild(d);
    S.bubble = d;
  }

  function request(text, rect) {
    S.text = text;
    S.rect = rect;
    showBubble(rect, RU ? 'Перевод…' : 'Translating…', true);
    try {
      var lang = (document.documentElement && document.documentElement.lang) || null;
      // The paragraph the selection sits in: a word or two is too little to
      // tell its language from, the text around it usually is not.
      var context = null;
      try {
        var node = window.getSelection().anchorNode;
        var el = node && (node.nodeType === 1 ? node : node.parentElement);
        var block = el && el.closest('p, li, td, blockquote, article, section, div');
        if (block) { context = (block.textContent || '').slice(0, 1000); }
      } catch (e) {}
      window.__TAURI__.core
        .invoke('plugin:page-bridge|request_selection_translation', { text: text, lang: lang, context: context })
        .then(function (out) {
          if (S.text !== text) { return; }
          adoptPalette(out && out.palette);
          var ui = (out && out.ui) || (RU ? 'ru' : 'en');
          var ru = ui === 'ru';
          if (out && out.sameLanguage) {
            showBubble(rect,
              (ru ? 'Фраза уже на этом языке. Другой язык перевода выбирается в Настройках → Перевод.'
                  : 'This is already in that language. Pick another target in Settings → Translation.'),
              true, langName(out.target, ui));
            return;
          }
          showBubble(rect, (out && out.text) || '–', false,
            out ? langName(out.source, ui) + ' → ' + langName(out.target, ui) : null);
        })
        .catch(function (err) {
          if (S.text === text) { showBubble(rect, String(err), true); }
        });
    } catch (e) {
      showBubble(rect, String(e), true);
    }
  }

  document.addEventListener('mouseup', function (e) {
    if (!S.enabled) { return; }
    // Ignore clicks on our own UI.
    if (S.button && S.button.contains(e.target)) { return; }
    if (S.bubble && S.bubble.contains(e.target)) { return; }

    setTimeout(function () {
      var sel = window.getSelection();
      if (!sel || sel.isCollapsed) { clear(); return; }
      var text = sel.toString().trim();
      // Two characters of nothing is a stray double-click, not a request.
      if (text.length < 2 || !/[\p{L}]{2}/u.test(text)) { clear(); return; }
      var range = sel.getRangeAt(0);
      var rect = range.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) { clear(); return; }
      showButton(rect, text);
    }, 0);
  }, true);

  document.addEventListener('mousedown', function (e) {
    if (S.button && S.button.contains(e.target)) { return; }
    if (S.bubble && S.bubble.contains(e.target)) { return; }
    clear();
  }, true);

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { clear(); }
  }, true);
})();
"#;
