(function () {
  if (window.__driftCookieUnlock) return;
  window.__driftCookieUnlock = true;

  // A dialog that is still up owns its lock. `[open]` covers <dialog>, the
  // ARIA roles cover everything built out of divs, which is most of them.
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

  // Only the values that actually prevent scrolling. `overflow: auto` or
  // `visible` is the page's own business and is left alone.
  function locked(element) {
    if (!element) return false;
    var style = window.getComputedStyle(element);
    if (style.overflow === 'hidden' || style.overflowY === 'hidden') return true;
    return style.position === 'fixed' && element === document.body;
  }

  function unlock(element) {
    if (!element) return;
    // Inline, with priority: the lock is usually an inline style itself, and
    // where it is a class the !important is what outranks the stylesheet.
    // `setProperty` rather than a <style> element, for the CSP reason
    // `dark_mode.rs` gives – style-src without 'unsafe-inline' drops the tag
    // but cannot stop this.
    element.style.setProperty('overflow', 'auto', 'important');
    element.style.setProperty('overflow-y', 'auto', 'important');
    if (element === document.body) {
      element.style.setProperty('position', 'static', 'important');
    }
    // Consent platforms conventionally mark the lock with a class; removing
    // the well-known ones stops the site's own code re-reading it as "still
    // open" and putting the lock straight back.
    ['modal-open', 'no-scroll', 'noscroll', 'overflow-hidden', 'scroll-lock', 'cookie-modal-open']
      .forEach(function (name) {
        if (element.classList && element.classList.contains(name)) {
          element.classList.remove(name);
        }
      });
  }

  // Whether the override below is currently in place. Without this the
  // unlock is permanent: an inline `overflow: auto !important` outranks
  // anything the page can write afterwards, so once a consent dialog had
  // been repaired the page could never lock scrolling again – every later
  // lightbox, drawer or modal it opened would scroll the background behind
  // it. The override has to come off as soon as something legitimate wants
  // the lock.
  var applied = false;

  function relock() {
    if (!applied) return;
    applied = false;
    [document.documentElement, document.body].forEach(function (element) {
      if (!element || !element.style) return;
      // Only the properties this script set. `removeProperty` on an inline
      // style the page wrote itself would be destroying the page's own
      // state, but these three were never the page's to begin with.
      element.style.removeProperty('overflow');
      element.style.removeProperty('overflow-y');
      element.style.removeProperty('position');
    });
  }

  function repair() {
    var root = document.documentElement;
    var body = document.body;

    // Something is up and owns the lock – a navigation drawer, a lightbox,
    // a modal the person opened themselves. Stand down, including undoing
    // an earlier repair, or the page's own lock cannot take effect.
    if (aDialogIsOpen()) {
      relock();
      return;
    }

    // Nothing locked: either the page never locked anything, or an earlier
    // repair is holding – and in both cases there is nothing to write.
    //
    // This early return is what keeps the observer from feeding itself:
    // `unlock` writes the `style` attribute, which is exactly what the
    // observer watches, so a pass that re-applied an override already in
    // place would schedule another pass, forever. After an unlock the
    // computed overflow is `auto`, `locked` is false, and the cycle stops
    // here.
    if (!locked(root) && !locked(body)) return;

    unlock(root);
    unlock(body);
    applied = true;
  }

  function watch() {
    if (!document.documentElement) return;
    repair();
    // The lock arrives with the site's own script, which runs after this
    // one – often seconds later, once the consent platform has loaded.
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
    // At document-start there is no <body> yet to observe.
    document.addEventListener('DOMContentLoaded', watch, { once: true });
  }
})();
