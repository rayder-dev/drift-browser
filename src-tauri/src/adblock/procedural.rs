//! In-page interpreter for uBlock Origin's procedural cosmetic filters.
//!
//! Filters like `example.com##.promo:has-text(Advertisement)` or
//! `##div:xpath(//div[@id="ad"])` cannot be expressed as CSS, so
//! adblock-rust hands them back as JSON for a content script to act on — see
//! `AdblockEngine::page_resources`. Anything expressible in plain CSS has
//! already been folded into the stylesheet by that point; only genuinely
//! procedural rules reach this script.
//!
//! The interpreter re-runs on DOM mutations because the elements these rules
//! target are, almost by definition, inserted after page load by the ad
//! script itself — a one-shot pass at document-start would match nothing.

use serde_json::Value;

/// Builds the script for one page's procedural filters.
///
/// Returns an empty string when there is nothing to do, so callers can skip
/// the injection entirely rather than paying for a no-op script on every
/// navigation (the overwhelmingly common case — most pages have no procedural
/// rules at all).
pub fn script(filters: &[String]) -> String {
    if filters.is_empty() {
        return String::new();
    }

    let payload: Vec<Value> = filters
        .iter()
        .filter_map(|f| serde_json::from_str::<Value>(f).ok())
        .collect();
    if payload.is_empty() {
        return String::new();
    }
    let Ok(json) = serde_json::to_string(&payload) else {
        return String::new();
    };

    format!("{INTERPRETER}\n__driftProcedural({json});")
}

const INTERPRETER: &str = r#"
function __driftProcedural(filters) {
  'use strict';
  if (window.__driftProceduralRan) { return; }
  window.__driftProceduralRan = true;

  // uBO's argument grammar: `/re/flags` is a regex, anything else is a
  // literal substring match.
  // Filter-authored patterns run against page text/attributes/computed style
  // with no length limit of their own – unlike `COLLECT_TOKENS_SCRIPT`'s
  // 4096-char cap for cosmetic tokens. A page can hold arbitrarily large
  // `textContent` on a node a site's own procedural rule already matches, and
  // `runOnce` re-scans on every mutation, so an unbounded string here is
  // unbounded work per DOM change rather than per page load. Capping the
  // *input* the test runs against (not the pattern, which comes from a
  // vetted filter list) keeps a pathological page from making every mutation
  // costlier without bound.
  var MAX_MATCH_INPUT = 4096;

  function toMatcher(arg) {
    var m = /^\/(.+)\/([gimsuy]*)$/.exec(arg);
    if (m !== null) {
      try {
        var re = new RegExp(m[1], m[2].replace('g', ''));
        return function (s) { return re.test(s.slice(0, MAX_MATCH_INPUT)); };
      } catch (e) { return function () { return false; }; }
    }
    return function (s) { return s.slice(0, MAX_MATCH_INPUT).indexOf(arg) !== -1; };
  }

  // `:matches-attr(name=value)` / `:matches-css(prop: value)` share this
  // shape; either half may itself be a regex.
  function splitPair(arg, sep) {
    var i = arg.indexOf(sep);
    if (i === -1) { return [arg, null]; }
    return [arg.slice(0, i).trim(), arg.slice(i + sep.length).trim()];
  }

  function queryAll(root, selector) {
    try { return Array.prototype.slice.call(root.querySelectorAll(selector)); }
    catch (e) { return []; }
  }

  // Each operator narrows the working set. `css-selector` after the first
  // position descends into matched elements; every other operator filters
  // the current set in place.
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
        // Page-level predicate: either every node survives or none does.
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
            // Numeric form: walk up exactly N parents.
            for (var s = 0; s < steps && node !== null; s++) { node = node.parentElement; }
          } else {
            // Selector form: nearest ancestor matching the selector.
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
        // With no prior nodes the expression is evaluated against the
        // document; otherwise it is evaluated relative to each node, which is
        // what `:xpath()` chained after a selector means.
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
          } catch (e) { /* malformed expression – skip this context */ }
        }
        return collected;
      }

      default:
        // An operator this build does not know about must not silently widen
        // the match: returning the unfiltered set would hide more than the
        // rule asked for.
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
        // The engine has already validated this string against its CSS
        // grammar, so appending is safe; `cssText` would clobber the page's
        // own inline styles instead of layering over them.
        node.style.cssText += ';' + action.arg;
        break;
      case 'remove-attr':
        node.removeAttribute(action.arg);
        break;
      case 'remove-class':
        node.classList.remove(action.arg);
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

  // Coalesced: an ad script can produce hundreds of mutations in a burst, and
  // re-running the whole rule set per mutation record would cost more than
  // the ads do. rAF also lines the pass up with the next paint, so a matched
  // element is hidden before it is ever shown.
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
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_filters_produces_no_script() {
        assert!(script(&[]).is_empty());
    }

    #[test]
    fn invalid_json_is_dropped_rather_than_breaking_the_payload() {
        assert!(script(&["not json".to_string()]).is_empty());
    }

    #[test]
    fn a_real_filter_is_embedded_as_an_array() {
        let filter = r#"{"selector":[{"type":"css-selector","arg":".ad"},"#.to_string()
            + r#"{"type":"has-text","arg":"Sponsored"}],"action":{"type":"remove"}}"#;
        let out = script(&[filter]);
        assert!(out.contains("__driftProcedural(["));
        assert!(out.contains("has-text"));
        assert!(out.contains("Sponsored"));
    }

    /// A valid filter alongside a broken one must still be applied — dropping
    /// the whole page's rules because one entry was malformed would be a much
    /// worse failure than skipping that entry.
    #[test]
    fn a_broken_entry_does_not_discard_its_neighbours() {
        let good = r#"{"selector":[{"type":"xpath","arg":"//div"}]}"#.to_string();
        let out = script(&["{{{".to_string(), good]);
        assert!(out.contains("xpath"));
    }
}
