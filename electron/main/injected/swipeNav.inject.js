(function () {
  if (window.__driftSwipeNav || window !== window.top) return;
  window.__driftSwipeNav = true;

  var THRESHOLD = 240;
  var IDLE_MS = 420;
  var sum = 0;
  var fired = false;
  var timer = 0;
  var BORN = Date.now();
  var SETTLE_MS = 800;
  var active = false;
  var foreign = false;

  function canScroll(el, dir) {
    var max = el.scrollWidth - el.clientWidth;
    if (max <= 1) return false;
    return dir < 0 ? el.scrollLeft > 0 : el.scrollLeft < max - 1;
  }

  function scrollsSideways(target, dir) {
    for (var el = target; el && el !== document.documentElement && el !== document.body; el = el.parentElement) {
      if (el.nodeType !== 1) continue;
      var overflow = getComputedStyle(el).overflowX;
      if ((overflow === "auto" || overflow === "scroll") && canScroll(el, dir)) return true;
    }
    return canScroll(document.scrollingElement || document.documentElement, dir);
  }

  window.addEventListener(
    "wheel",
    function (e) {
      if (!e.isTrusted || e.ctrlKey || e.defaultPrevented) return;
      if (!active) {
        active = true;
        foreign = Date.now() - BORN < SETTLE_MS;
      }
      clearTimeout(timer);
      timer = setTimeout(function () {
        sum = 0;
        fired = false;
        active = false;
      }, IDLE_MS);
      if (fired || foreign) return;
      if (Math.abs(e.deltaX) < Math.abs(e.deltaY) * 1.5 || e.deltaX === 0) {
        sum = 0;
        return;
      }
      var dir = e.deltaX < 0 ? -1 : 1;
      if (scrollsSideways(e.target, dir)) {
        sum = 0;
        return;
      }
      if (sum !== 0 && (sum < 0) !== (dir < 0)) sum = 0;
      sum += e.deltaX;
      if (Math.abs(sum) < THRESHOLD) return;
      fired = true;
      try {
        window.__DRIFT__.core.invoke("plugin:page-bridge|swipe_navigate", { direction: sum < 0 ? "back" : "forward" });
      } catch (err) {}
    },
    { passive: true, capture: true }
  );
})();
