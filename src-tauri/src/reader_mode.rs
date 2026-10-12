use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Webview};


use crate::state::browser_state::BrowserState;
use crate::state::tab_state::tab_webview_label;

/// One block of a tab's extracted article content, in document order.
/// Deliberately *not* raw HTML: the extraction script below only ever reads
/// `textContent`/attribute values off the page's DOM and sends primitive
/// strings back over `invoke()`, so there is nothing here a hostile page
/// could use to inject markup or script into the chrome UI that renders
/// this — `ReadingPanel.tsx` builds real DOM nodes from these fields, it
/// never does `dangerouslySetInnerHTML` with page-supplied content.
#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ReadingBlock {
    Heading { level: u8, text: String },
    Paragraph { text: String },
    ListItem { text: String },
    Quote { text: String },
    Image { src: String, alt: String },
}

/// Most blocks kept from one extraction, and the most text across all of
/// them. An article is hundreds of blocks and tens of thousands of
/// characters; these are an order of magnitude above that.
///
/// The extraction script is careful about what it collects, and none of that
/// binds: `reading_mode_extract` sits on the `page-bridge`, which every
/// `http(s)` origin has, so a page can call it directly, unprompted, with a
/// payload of any size — which then crosses to the chrome, lands in the
/// panel's state, and goes to disk verbatim if the person saves the article.
/// The same bound the page-text index keeps for the same reason.
const MAX_BLOCKS: usize = 2000;
const MAX_TOTAL_CHARS: usize = 400_000;
/// A title and a site name are one line each in the panel's header.
const MAX_HEADING_CHARS: usize = 300;

fn clamp(text: String, budget: &mut usize) -> String {
    let kept: String = text.chars().take(*budget).collect();
    *budget -= kept.chars().count();
    kept
}

/// What is worth keeping out of an extraction a page reported — see
/// `MAX_BLOCKS`. Blocks past the budget are dropped whole rather than the
/// article being refused: the beginning of a very long piece is still worth
/// reading, which is the same call `translate_text` makes about a very long
/// selection.
pub fn clamp_blocks(blocks: Vec<ReadingBlock>) -> Vec<ReadingBlock> {
    let mut budget = MAX_TOTAL_CHARS;
    let mut kept = Vec::new();
    for block in blocks.into_iter().take(MAX_BLOCKS) {
        if budget == 0 {
            break;
        }
        kept.push(match block {
            ReadingBlock::Heading { level, text } => ReadingBlock::Heading {
                level,
                text: clamp(text, &mut budget),
            },
            ReadingBlock::Paragraph { text } => ReadingBlock::Paragraph {
                text: clamp(text, &mut budget),
            },
            ReadingBlock::ListItem { text } => ReadingBlock::ListItem {
                text: clamp(text, &mut budget),
            },
            ReadingBlock::Quote { text } => ReadingBlock::Quote {
                text: clamp(text, &mut budget),
            },
            ReadingBlock::Image { src, alt } => ReadingBlock::Image {
                src: src.chars().take(MAX_HEADING_CHARS * 10).collect(),
                alt: alt.chars().take(MAX_HEADING_CHARS).collect(),
            },
        });
    }
    kept
}

/// One line of the panel's header, cut to fit — see `MAX_HEADING_CHARS`.
pub fn clamp_heading(text: String) -> String {
    text.chars().take(MAX_HEADING_CHARS).collect()
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingModeContent {
    pub tab_id: String,
    pub title: String,
    pub site_name: String,
    pub blocks: Vec<ReadingBlock>,
}

/// A small readability-style heuristic (same candidate-scoring approach the
/// old in-place Reader Mode used), injected via `webview.eval()` — the same
/// mechanism `commands::tabs::create_tab`'s `on_page_load` already uses for
/// cosmetic ad-block CSS, and the plugin content-script system. Unlike that
/// old mode, this never mutates the page: it only reads text out of the
/// chosen candidate element and reports it back to Rust via
/// `reading_mode_extract`, since `webview.eval()` has no return value.
const READING_EXTRACT_SCRIPT: &str = r##"(function () {
  var EXCLUDE_SELECTOR = "nav, aside, form, script, style, [role='navigation']";

  // Scores each paragraph's parent *and* grandparent (grandparent at half
  // weight), one pass over every <p> on the page, instead of the old
  // approach (score every <article>/<main>/<section>/<div> on the page by
  // re-querying *its* descendant <p>s each time). That was O(candidates ×
  // paragraphs-per-candidate) – on a real page with thousands of divs this
  // either froze the tab's JS thread long enough that the panel never got
  // its callback and sat on "Extracting article…" forever, or it
  // "succeeded" by picking whichever huge wrapping div (comments,
  // related-articles rail, footer and all) happened to contain the most
  // total paragraph text, which is readable in the sense that there's text
  // on screen but not in the sense of being the article. This stays
  // O(paragraphs) – crediting two ancestor levels instead of just one is
  // still one upward walk per paragraph, not a re-scan of the page.
  //
  // Only the immediate parent used to be credited, which landed on nothing
  // at all (falling through to a raw document.body dump) on pages that
  // wrap each paragraph in its own inner <div> before a shared outer
  // container – a portal/homepage layout with several short text blocks
  // (each a couple of paragraphs in their own box) is exactly that shape:
  // no single *parent* ever accumulates much text, even though a shared
  // *grandparent* two levels up clearly does.
  function findContent() {
    var explicit = document.querySelector("article, [role='main'], main");
    var scores = new Map();
    var paragraphs = document.querySelectorAll("p");
    for (var i = 0; i < paragraphs.length; i++) {
      var p = paragraphs[i];
      if (p.closest(EXCLUDE_SELECTOR)) continue;
      var text = (p.innerText || "").trim();
      if (text.length < 20) continue; // nav links, captions, boilerplate
      var parent = p.parentElement;
      if (!parent) continue;
      scores.set(parent, (scores.get(parent) || 0) + text.length);
      var grandparent = parent.parentElement;
      if (grandparent) {
        scores.set(grandparent, (scores.get(grandparent) || 0) + text.length * 0.5);
      }
    }
    var best = null;
    var bestScore = 0;
    scores.forEach(function (score, el) {
      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    });
    // Lenient on purpose: this only has to clear "clearly not boilerplate",
    // not "definitely the whole article" – the block-building pass below
    // still walks the winning candidate's own subtree and picks up
    // everything readable inside it either way.
    var MIN_SCORE = 80;
    // An explicit <article>/[role=main]/<main> wins whenever it actually
    // contains the winning paragraph cluster – it's a stronger signal than
    // the heuristic alone – but only if it does contain real body text
    // itself; a near-empty <main> that just wraps a totally different
    // high-scoring div elsewhere on the page is worse than the heuristic's
    // own pick.
    if (explicit && bestScore >= MIN_SCORE && explicit.contains(best)) {
      return explicit;
    }
    if (best && bestScore >= MIN_SCORE) return best;
    // Nothing cleared the bar – an explicit landmark is still a better bet
    // than a raw whole-page dump, even without much of a text-density
    // signal backing it.
    if (explicit) return explicit;
    return document.body;
  }

  // If the user selected some text on the page before opening/refreshing
  // reading mode, honor that as an explicit override of the auto-detected
  // article container – the heuristic above is a guess, and a guess that
  // picks the wrong div (or bails to a raw document.body dump) is exactly
  // when a manual selection is most useful. Falls through to findContent()
  // when there's no selection (the common case).
  function getSelectionAncestor() {
    var sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    var container = sel.getRangeAt(0).commonAncestorContainer;
    var el = container.nodeType === 1 ? container : container.parentElement;
    return el || null;
  }

  var BLOCK_SELECTOR = "h1, h2, h3, h4, h5, h6, p, li, blockquote, img";
  var TEXT_BLOCK_SELECTOR = "h1, h2, h3, h4, h5, h6, p, li, blockquote";

  // `Element.querySelectorAll` only ever matches *descendants* – never the
  // element it's called on. That's invisible for findContent()'s picks
  // (always a wrapping container, never a block itself), but a selection
  // confined to a single paragraph makes getSelectionAncestor() return
  // that very <p>, and `p.querySelectorAll(...)` then finds nothing inside
  // it, extraction reports zero blocks, and the panel says there's no
  // readable content – exactly backwards for a selection that plainly had
  // text in it.
  function collectBlockNodes(root) {
    if (root.matches && root.matches(BLOCK_SELECTOR)) return [root];
    return root.querySelectorAll(BLOCK_SELECTOR);
  }

  function extract() {
    var best = getSelectionAncestor() || findContent();
    var HEADING_LEVEL = { H1: 1, H2: 2, H3: 3, H4: 4, H5: 5, H6: 6 };
    var blocks = [];
    var nodes = collectBlockNodes(best);
    for (var j = 0; j < nodes.length; j++) {
      var node = nodes[j];
      if (node.closest(EXCLUDE_SELECTOR)) continue;
      // Not what the reader sees on the page, not in the article either:
      // hidden menus, collapsed sign-up forms, off-screen templates.
      if (node.checkVisibility && !node.checkVisibility({ visibilityProperty: true })) continue;
      var tag = node.tagName;
      // Text inside another text block is already part of that one:
      // `<li><p>…</p></li>` and `<blockquote><p>…</p></blockquote>`, the
      // usual markup for both, put every such paragraph in the panel twice.
      // Pictures are exempt -- `<p><img></p>` is how most of them are placed.
      if (tag !== "IMG" && node !== best) {
        var outer = node.parentElement && node.parentElement.closest(TEXT_BLOCK_SELECTOR);
        if (outer && best.contains(outer)) continue;
      }
      if (tag === "IMG") {
        // Tracking pixels and spacer images are not illustrations.
        if (node.naturalWidth && node.naturalWidth < 48) continue;
        var src = node.currentSrc || node.getAttribute("src") || node.getAttribute("data-src") || "";
        if (!src) continue;
        try {
          var resolved = new URL(src, location.href);
          if (resolved.protocol !== "http:" && resolved.protocol !== "https:") continue;
          blocks.push({ type: "image", src: resolved.href, alt: node.alt || "" });
        } catch (e) {}
        continue;
      }
      var text = (node.innerText || "").trim();
      if (!text) continue;
      if (HEADING_LEVEL[tag]) {
        blocks.push({ type: "heading", level: HEADING_LEVEL[tag], text: text });
      } else if (tag === "LI") {
        blocks.push({ type: "listItem", text: text });
      } else if (tag === "BLOCKQUOTE") {
        blocks.push({ type: "quote", text: text });
      } else {
        blocks.push({ type: "paragraph", text: text });
      }
    }
    return blocks;
  }

  // However extraction goes, the panel must hear back – an uncaught
  // exception here previously meant `invoke` never ran at all, leaving the
  // panel stuck showing "Extracting article…" with no way out short of
  // closing it. Reporting empty blocks on failure instead lets it fall
  // through to the panel's own "couldn't find readable content" message.
  var blocks = [];
  try {
    blocks = extract();
  } catch (e) {}

  window.__TAURI__.core.invoke("plugin:page-bridge|reading_mode_extract", {
    title: document.title || "",
    siteName: location.hostname || "",
    blocks: blocks,
  }).catch(function () {});
})();"##;

/// Opens the reading-mode side panel for tab `id`: reserves
/// `browser_state::READING_PANEL_WIDTH` on the right of the content area
/// (see `commands::tabs::content_size`) and kicks off extraction. The
/// result arrives asynchronously as a `reading-mode-content` event once
/// `reading_mode_extract` receives it back from the page.
/// Tabs asked for their article and not yet answered.
///
/// `reading_mode_extract` is a page-bridge command, so every page can call
/// it, at any moment, with whatever "article" it likes: a page in another
/// tab replaced the text in the reading panel while someone read something
/// else in it. Only a tab that `open_reading_mode` asked is listened to, and
/// only once per asking — the same rule `snapshot_waiters` applies to tab
/// snapshots.
static AWAITING_EXTRACT: std::sync::Mutex<Option<std::collections::HashSet<String>>> =
    std::sync::Mutex::new(None);

fn awaiting() -> std::sync::MutexGuard<'static, Option<std::collections::HashSet<String>>> {
    AWAITING_EXTRACT.lock().unwrap_or_else(|e| e.into_inner())
}

#[tauri::command]
pub fn open_reading_mode(app: AppHandle, id: String) -> Result<(), String> {
    awaiting().get_or_insert_with(Default::default).insert(id.clone());
    let window = crate::browser_window::of_tab(&app, &id);
    app.state::<BrowserState>()
        .reading_panel_open
        .lock()
        .insert(window.clone());
    crate::commands::tabs::reposition_window(&app, &window)?;
    let webview = app
        .get_webview(&tab_webview_label(&id))
        .ok_or_else(|| format!("no webview for tab \"{id}\""))?;
    webview
        .eval(READING_EXTRACT_SCRIPT)
        .map_err(|e| e.to_string())
}

/// Closes the reading-mode side panel, giving the reclaimed width back to
/// the content webview.
#[tauri::command]
pub fn close_reading_mode(app: AppHandle, webview: tauri::Webview) -> Result<(), String> {
    let window = crate::browser_window::of_webview(&webview);
    if let Some(set) = awaiting().as_mut() {
        set.clear();
    }
    app.state::<BrowserState>()
        .reading_panel_open
        .lock()
        .remove(&window);
    crate::commands::tabs::reposition_window(&app, &window)
}

/// Receives one tab's extracted content from `READING_EXTRACT_SCRIPT` and
/// re-broadcasts it to the chrome UI as `reading-mode-content`. The tab id
/// is derived from the caller's own (unspoofable) webview label rather than
/// trusting a client-supplied one — the same discipline
/// `plugins::content_bridge` uses for its bridge command, since
/// `withGlobalTauri` exposes `window.__TAURI__` (and therefore this
/// command) to arbitrary page JS running in any `tab-*` webview.
#[tauri::command]
pub fn reading_mode_extract(
    app: AppHandle,
    webview: Webview,
    title: String,
    site_name: String,
    blocks: Vec<ReadingBlock>,
) -> Result<(), String> {
    let tab_id = webview
        .label()
        .strip_prefix("tab-")
        .ok_or_else(|| "not called from a tab webview".to_string())?
        .to_string();
    let asked = awaiting().as_mut().is_some_and(|set| set.remove(&tab_id));
    if !asked {
        return Err("no reading-mode extraction was requested for this tab".to_string());
    }
    let window = crate::browser_window::of_tab(&app, &tab_id);
    let _ = app.emit_to(
        window.as_str(),
        "reading-mode-content",
        ReadingModeContent {
            tab_id,
            title: clamp_heading(title),
            site_name: clamp_heading(site_name),
            blocks: clamp_blocks(blocks),
        },
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn para(text: &str) -> ReadingBlock {
        ReadingBlock::Paragraph { text: text.into() }
    }

    /// A real article passes through untouched — the bounds are for a page
    /// that called the bridge directly, not for the extraction script.
    #[test]
    fn an_ordinary_article_is_left_alone() {
        let blocks: Vec<ReadingBlock> = (0..300).map(|i| para(&format!("Paragraph {i}"))).collect();
        let out = clamp_blocks(blocks);
        assert_eq!(out.len(), 300);
        match &out[299] {
            ReadingBlock::Paragraph { text } => assert_eq!(text, "Paragraph 299"),
            _ => panic!("wrong block kind"),
        }
    }

    #[test]
    fn a_flood_of_blocks_is_cut_to_the_cap() {
        let blocks: Vec<ReadingBlock> = (0..MAX_BLOCKS * 3).map(|_| para("x")).collect();
        assert_eq!(clamp_blocks(blocks).len(), MAX_BLOCKS);
    }

    /// Blocks under the count cap can still carry any amount of text
    /// between them, so the character budget is the bound that actually
    /// holds.
    #[test]
    fn the_text_budget_stops_a_few_enormous_blocks() {
        let blocks = vec![
            para(&"x".repeat(MAX_TOTAL_CHARS * 2)),
            para("never reached"),
        ];
        let out = clamp_blocks(blocks);
        assert_eq!(out.len(), 1);
        match &out[0] {
            ReadingBlock::Paragraph { text } => {
                assert_eq!(text.chars().count(), MAX_TOTAL_CHARS);
            }
            _ => panic!("wrong block kind"),
        }
    }

    #[test]
    fn a_title_is_cut_to_one_line() {
        assert_eq!(
            clamp_heading("t".repeat(50_000)).chars().count(),
            MAX_HEADING_CHARS
        );
    }
}
