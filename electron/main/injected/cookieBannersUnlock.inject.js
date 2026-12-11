(function () {
  if (window.__driftCookieUnlock) return;
  if (window.top !== window) return;
  window.__driftCookieUnlock = true;

  var DIALOG = '[role="dialog"],[role="alertdialog"],dialog[open],[aria-modal="true"]';

  function visible(element) {
    if (!element || !element.getClientRects) return false;
    if (element.getClientRects().length === 0) return false;
    var style = window.getComputedStyle(element);
    return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
  }

  function aDialogIsOpen() {
    var candidates = document.querySelectorAll(DIALOG);
    for (var i = 0; i < candidates.length; i++) {
      if (visible(candidates[i])) return true;
    }
    return false;
  }

  function locked(element) {
    if (!element) return false;
    var style = window.getComputedStyle(element);
    if (style.overflow === 'hidden' || style.overflowY === 'hidden') return true;
    return style.position === 'fixed' && element === document.body;
  }

  function unlock(element) {
    if (!element) return;
    element.style.setProperty('overflow', 'auto', 'important');
    element.style.setProperty('overflow-y', 'auto', 'important');
    if (element === document.body) {
      element.style.setProperty('position', 'static', 'important');
    }
    ['modal-open', 'no-scroll', 'noscroll', 'overflow-hidden', 'scroll-lock', 'cookie-modal-open']
      .forEach(function (name) {
        if (element.classList && element.classList.contains(name)) {
          element.classList.remove(name);
        }
      });
  }

  var applied = false;

  function relock() {
    if (!applied) return;
    applied = false;
    [document.documentElement, document.body].forEach(function (element) {
      if (!element || !element.style) return;
      element.style.removeProperty('overflow');
      element.style.removeProperty('overflow-y');
      element.style.removeProperty('position');
    });
  }

  function repair() {
    var root = document.documentElement;
    var body = document.body;

    if (aDialogIsOpen()) {
      relock();
      return;
    }

    if (!locked(root) && !locked(body)) return;

    if (!applied) {
      var fits = root.scrollHeight <= window.innerHeight + 2 && (!body || body.scrollHeight <= window.innerHeight + 2);
      if (fits) return;
    }

    unlock(root);
    unlock(body);
    applied = true;
  }

  function watch() {
    if (!document.documentElement) return;
    repair();
    var observer = new MutationObserver(repair);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style', 'class'],
    });
    if (document.body) {
      observer.observe(document.body, { attributes: true, attributeFilter: ['style', 'class'] });
    }
  }

  if (document.body) {
    watch();
  } else {
    document.addEventListener('DOMContentLoaded', watch, { once: true });
  }
})();
