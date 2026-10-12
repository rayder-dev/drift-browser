(function () {
  try {
    if (window.__driftPipSuppress) return;
    if (!window.HTMLVideoElement) return;

    var proto = HTMLVideoElement.prototype;
    var descriptor = Object.getOwnPropertyDescriptor(proto, "disablePictureInPicture");
    if (descriptor && descriptor.configurable) {
      Object.defineProperty(proto, "disablePictureInPicture", {
        configurable: true,
        enumerable: descriptor.enumerable,
        get: function () { return false; },
        set: function () {},
      });
    }

    // `setAttribute` rather than the property: the property is the one just
    // masked, and it is the attribute the engine reads.
    function mark(node) {
      try {
        if (node && node.tagName === "VIDEO") node.setAttribute("disablepictureinpicture", "");
      } catch (e) {}
    }

    function markAll(root) {
      try {
        mark(root);
        if (root && root.querySelectorAll) {
          Array.prototype.forEach.call(root.querySelectorAll("video"), mark);
        }
      } catch (e) {}
    }

    function suppress() {
      markAll(document);
      if (!window.MutationObserver) return;
      // Re-attached on every call rather than only created once: at document
      // creation there may be no `documentElement` to watch yet, and the one
      // that exists then can still be replaced by the real parse.
      if (window.__driftPipObserver) window.__driftPipObserver.disconnect();
      if (!document.documentElement && !document.body) return;
      // A site's player is usually built after this script runs, and some
      // (YouTube among them) re-create the element on every navigation
      // within the page – so a one-off sweep is not enough. Attribute
      // changes are watched too: writing the property is neutered above,
      // but a player that sets the attribute directly could still clear it.
      window.__driftPipObserver = new MutationObserver(function (records) {
        for (var i = 0; i < records.length; i++) {
          var record = records[i];
          if (record.type === "attributes") {
            if (!record.target.hasAttribute("disablepictureinpicture")) mark(record.target);
            continue;
          }
          Array.prototype.forEach.call(record.addedNodes, markAll);
        }
      });
      window.__driftPipObserver.observe(document.documentElement || document, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["disablepictureinpicture"],
      });
    }

    window.__driftPipSuppress = suppress;
    suppress();
    document.addEventListener("DOMContentLoaded", suppress);
  } catch (e) {}
})();