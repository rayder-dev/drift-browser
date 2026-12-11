(function () {
  if (window.__driftTypingFocus) return;
  window.__driftTypingFocus = true;

  var invoke = function (cmd, args) {
    try {
      return window.__DRIFT__.core.invoke("plugin:page-bridge|" + cmd, args);
    } catch (e) {
      return Promise.resolve();
    }
  };

  var NOT_TEXT = { button: 1, checkbox: 1, radio: 1, range: 1, color: 1, file: 1, submit: 1, reset: 1, image: 1 };

  function isEditable(el) {
    if (!el || el.nodeType !== 1) return false;
    var tag = el.tagName;
    if (tag === "TEXTAREA") return !el.readOnly && !el.disabled;
    if (tag === "INPUT") return !NOT_TEXT[String(el.type || "text").toLowerCase()] && !el.readOnly && !el.disabled;
    return el.isContentEditable === true;
  }

  var last = false;
  function report(value) {
    if (value === last) return;
    last = value;
    invoke("report_typing_focus", { editable: value });
  }

  function check() {
    var el = document.activeElement;
    while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
    report(isEditable(el));
  }

  document.addEventListener("focusin", check, true);
  document.addEventListener("focusout", function () { setTimeout(check, 0); }, true);
  window.addEventListener("pagehide", function () { report(false); });
})();
