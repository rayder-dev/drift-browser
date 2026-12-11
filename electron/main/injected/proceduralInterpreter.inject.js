function __driftProcedural(filters) {
  'use strict';
  if (window.__driftProceduralRan) { return; }
  window.__driftProceduralRan = true;

  var MAX_MATCH_INPUT = 4096;

  function toMatcher(arg) {
    var m = /^\/(.+)\/([gimsuy]*)$/.exec(arg);
    if (m !== null) {
      try {
        var re = new RegExp(m[1], m[2].replace(/[gy]/g, ''));
        return function (s) { return re.test(s.slice(0, MAX_MATCH_INPUT)); };
      } catch (e) { return function () { return false; }; }
    }
    return function (s) { return s.slice(0, MAX_MATCH_INPUT).indexOf(arg) !== -1; };
  }

  function splitPair(arg, sep) {
    var i = arg.indexOf(sep);
    if (i === -1) { return [arg, null]; }
    return [arg.slice(0, i).trim(), arg.slice(i + sep.length).trim()];
  }

  function queryAll(root, selector) {
    try { return Array.prototype.slice.call(root.querySelectorAll(selector)); }
    catch (e) { return []; }
  }

  function applyOperator(nodes, op, first) {
    var arg = op.arg;
    switch (op.type) {
      case 'css-selector':
        if (first) { return queryAll(document, arg); }
        var out = [];
        for (var i = 0; i < nodes.length; i++) {
          var found = queryAll(nodes[i], arg);
          for (var j = 0; j < found.length; j++) {
            if (out.indexOf(found[j]) === -1) { out.push(found[j]); }
          }
        }
        return out;

      case 'has-text': {
        var test = toMatcher(arg);
        return nodes.filter(function (n) { return test(n.textContent || ''); });
      }

      case 'min-text-length': {
        var min = parseInt(arg, 10);
        if (isNaN(min)) { return []; }
        return nodes.filter(function (n) { return (n.textContent || '').length >= min; });
      }

      case 'matches-path': {
        var testPath = toMatcher(arg);
        return testPath(location.pathname + location.search) ? nodes : [];
      }

      case 'matches-attr': {
        var pair = splitPair(arg, '=');
        var nameTest = toMatcher(pair[0]);
        var valueTest = pair[1] === null ? null : toMatcher(pair[1]);
        return nodes.filter(function (n) {
          var attrs = n.attributes;
          for (var i = 0; i < attrs.length; i++) {
            if (!nameTest(attrs[i].name)) { continue; }
            if (valueTest === null || valueTest(attrs[i].value)) { return true; }
          }
          return false;
        });
      }

      case 'matches-css':
      case 'matches-css-before':
      case 'matches-css-after': {
        var pseudo = op.type === 'matches-css-before' ? '::before'
                   : op.type === 'matches-css-after' ? '::after' : null;
        var cssPair = splitPair(arg, ':');
        if (cssPair[1] === null) { return []; }
        var prop = cssPair[0];
        var cssTest = toMatcher(cssPair[1]);
        return nodes.filter(function (n) {
          try {
            var style = window.getComputedStyle(n, pseudo);
            return style !== null && cssTest(style.getPropertyValue(prop) || '');
          } catch (e) { return false; }
        });
      }

      case 'upward': {
        var steps = parseInt(arg, 10);
        var result = [];
        for (var k = 0; k < nodes.length; k++) {
          var node = nodes[k];
          if (!isNaN(steps)) {
            for (var s = 0; s < steps && node !== null; s++) { node = node.parentElement; }
          } else {
            try { node = node.parentElement === null ? null : node.parentElement.closest(arg); }
            catch (e) { node = null; }
          }
          if (node !== null && node !== undefined && result.indexOf(node) === -1) {
            result.push(node);
          }
        }
        return result;
      }

      case 'xpath': {
        var collected = [];
        var contexts = first ? [document] : nodes;
        for (var c = 0; c < contexts.length; c++) {
          try {
            var it = document.evaluate(arg, contexts[c], null,
              XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
            for (var x = 0; x < it.snapshotLength; x++) {
              var item = it.snapshotItem(x);
              if (item instanceof Element && collected.indexOf(item) === -1) {
                collected.push(item);
              }
            }
          } catch (e) { }
        }
        return collected;
      }

      default:
        return [];
    }
  }

  function applyAction(node, action) {
    if (action === null || action === undefined) {
      node.style.setProperty('display', 'none', 'important');
      return;
    }
    switch (action.type) {
      case 'remove':
        node.remove();
        break;
      case 'style':
        var wanted = document.createElement('span').style;
        wanted.cssText = action.arg;
        var differs = false;
        for (var p = 0; p < wanted.length; p++) {
          var prop = wanted[p];
          if (node.style.getPropertyValue(prop) !== wanted.getPropertyValue(prop) ||
              node.style.getPropertyPriority(prop) !== wanted.getPropertyPriority(prop)) { differs = true; break; }
        }
        if (differs) { node.style.cssText += ';' + action.arg; }
        break;
      case 'remove-attr':
        node.removeAttribute(action.arg);
        break;
      case 'remove-class':
        if (node.classList.contains(action.arg)) { node.classList.remove(action.arg); }
        break;
      default:
        break;
    }
  }

  function runOnce() {
    for (var i = 0; i < filters.length; i++) {
      var filter = filters[i];
      var selector = filter.selector;
      if (!Array.isArray(selector) || selector.length === 0) { continue; }
      var nodes = [];
      for (var j = 0; j < selector.length; j++) {
        nodes = applyOperator(nodes, selector[j], j === 0);
        if (nodes.length === 0) { break; }
      }
      for (var k = 0; k < nodes.length; k++) {
        try { applyAction(nodes[k], filter.action); } catch (e) { }
      }
    }
  }

  var scheduled = false;
  function schedule() {
    if (scheduled) { return; }
    scheduled = true;
    requestAnimationFrame(function () { scheduled = false; runOnce(); });
  }

  function start() {
    runOnce();
    try {
      new MutationObserver(schedule).observe(document.documentElement, {
        subtree: true, childList: true, attributes: true,
        attributeFilter: ['class', 'id', 'style']
      });
    } catch (e) { }
  }

  if (document.documentElement !== null) {
    start();
  } else {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  }
}
