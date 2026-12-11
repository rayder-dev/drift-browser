(function () {
  if (window.__driftFeedAds || window !== window.top) return;
  window.__driftFeedAds = true;

  var MIN_CARDS = 6;
  var MIN_TEXT = 40;
  var TEXT_SHARE = 0.7;
  var MAX_SHARE = 0.25;
  var MIN_W = 120;
  var MIN_H = 90;
  var SWEEPS = 14;
  var SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, LINK: 1, META: 1 };

  function textLength(el, limit) {
    var n = 0;
    var stack = [el];
    while (stack.length && n < limit) {
      var node = stack.pop();
      if (node.nodeType === 3) {
        n += node.nodeValue.trim().length;
        continue;
      }
      if (node.nodeType !== 1 || SKIP[node.tagName]) continue;
      for (var c = node.firstChild; c; c = c.nextSibling) stack.push(c);
    }
    return n;
  }

  function hasHeadlineLink(card) {
    var links = card.querySelectorAll("a[href]");
    for (var i = 0; i < links.length && i < 12; i++) if (textLength(links[i], 15) >= 15) return true;
    return false;
  }

  function sizeOf(el) {
    var r = el.getBoundingClientRect();
    return { w: r.width, h: r.height };
  }

  function holdsOnlyAPicture(card) {
    if (textLength(card, 8) >= 8) return false;
    if (card.querySelector("iframe[src*='youtube'], iframe[src*='vimeo'], iframe[src*='player'], iframe[src*='video'], video")) return false;
    if (card.querySelector("button, input, form, select, textarea")) return false;
    if (card.querySelector("iframe, ins, [id^='google_ads'], [id^='div-gpt-ad']")) return true;
    if (!card.querySelector("img, picture, canvas, svg")) return false;
    return card.querySelectorAll("a").length <= 2;
  }

  function classesInside(card) {
    var set = {};
    var els = card.querySelectorAll("*");
    for (var i = 0; i < els.length && i < 80; i++) {
      var cn = els[i].getAttribute("class");
      if (!cn) continue;
      var parts = cn.split(" ");
      for (var j = 0; j < parts.length; j++) if (parts[j]) set[parts[j]] = 1;
    }
    return set;
  }

  function attributeNames(card) {
    var set = {};
    for (var i = 0; i < card.attributes.length; i++) {
      var n = card.attributes[i].name;
      if (n !== "class" && n !== "style" && n !== "id" && n !== "data-drift-feed-ad") set[n] = 1;
    }
    return set;
  }

  function common(sets, share) {
    var freq = {};
    var out = {};
    var need = Math.max(2, Math.ceil(sets.length * share));
    for (var i = 0; i < sets.length; i++) for (var key in sets[i]) freq[key] = (freq[key] || 0) + 1;
    for (var k in freq) if (freq[k] >= need) out[k] = 1;
    return out;
  }

  function hasAny(set) {
    for (var key in set) return true;
    return false;
  }

  function share(set, among) {
    var total = 0;
    var hit = 0;
    for (var key in set) {
      total++;
      if (among[key]) hit++;
    }
    return total === 0 ? 0 : hit / total;
  }

  function median(list) {
    var s = list.slice().sort(function (a, b) { return a - b; });
    return s.length ? s[Math.floor(s.length / 2)] : 0;
  }

  function check(parent) {
    var kids = parent.children;
    var counts = {};
    var best = "";
    var bestN = 0;
    var k;
    for (k = 0; k < kids.length; k++) {
      var tag = kids[k].tagName;
      if (SKIP[tag]) continue;
      counts[tag] = (counts[tag] || 0) + 1;
      if (counts[tag] > bestN) {
        bestN = counts[tag];
        best = tag;
      }
    }
    if (bestN < MIN_CARDS) return;
    var cards = [];
    for (k = 0; k < kids.length; k++) if (kids[k].tagName === best) cards.push(kids[k]);
    var texty = 0;
    var headlined = 0;
    var widths = [];
    var classSets = [];
    var attrSets = [];
    var candidates = [];
    for (k = 0; k < cards.length; k++) {
      var card = cards[k];
      if (textLength(card, MIN_TEXT) >= MIN_TEXT) {
        texty++;
        if (hasHeadlineLink(card)) headlined++;
        widths.push(sizeOf(card).w);
        if (classSets.length < 30) {
          classSets.push(classesInside(card));
          attrSets.push(attributeNames(card));
        }
      } else if (holdsOnlyAPicture(card)) {
        candidates.push(card);
      }
    }
    if (candidates.length === 0 || texty < cards.length * TEXT_SHARE || headlined < texty * 0.7) return;
    if (candidates.length > Math.max(1, Math.floor(cards.length * MAX_SHARE))) return;
    var wide = median(widths);
    var usualClasses = common(classSets, 0.4);
    var usualAttributes = common(attrSets, 0.5);
    for (k = 0; k < candidates.length; k++) {
      var s = sizeOf(candidates[k]);
      if (s.w < MIN_W || s.h < MIN_H || s.w < wide * 0.5) continue;
      if (hasAny(usualAttributes) ? share(attributeNames(candidates[k]), usualAttributes) >= 0.6 : share(classesInside(candidates[k]), usualClasses) >= 0.5) continue;
      candidates[k].setAttribute("data-drift-feed-ad", "");
      candidates[k].style.setProperty("display", "none", "important");
    }
  }

  function sweep() {
    if (window.__driftAdblockOff || !document.body) return;
    var all = document.body.querySelectorAll("*");
    var limit = Math.min(all.length, 8000);
    for (var i = 0; i < limit; i++) {
      var p = all[i];
      if (p.childElementCount >= MIN_CARDS && p.childElementCount <= 500 && !SKIP[p.tagName]) {
        try {
          check(p);
        } catch (e) {}
      }
    }
  }

  var runs = 0;
  var timer = 0;
  function later(ms) {
    if (runs >= SWEEPS || timer) return;
    timer = setTimeout(function () {
      timer = 0;
      runs++;
      sweep();
      if (runs < 3) later(2500);
    }, ms);
  }

  function start() {
    later(1200);
    try {
      new MutationObserver(function () { later(1500); }).observe(document.body, { childList: true, subtree: true });
    } catch (e) {}
  }
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
})();
