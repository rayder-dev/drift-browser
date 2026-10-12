//! Assembles the one script that applies all cosmetic filtering to a page.
//!
//! Timing is the whole point of this module. Cosmetic CSS used to be injected
//! on `PageLoadEvent::Finished` — after `load`, by which time every ad on the
//! page has been laid out and painted. The user saw the ad, then saw it
//! disappear and the page reflow around it. Built here as a single
//! self-contained script, it can instead be handed to WebView2's
//! `Page.addScriptToEvaluateOnNewDocument` before the document exists, which
//! is the same point uBlock Origin and Brave inject at.
//!
//! The script is idempotent: `commands::tabs` also runs it once the page has
//! finished loading, as a safety net for the case where the document-start
//! install did not take. When document-start worked, that second run does
//! nothing.

use super::engine::PageResources;
use super::procedural;

/// Marker used to make a second run a no-op. Keyed per page, not per tab —
/// a navigation gets a fresh JS global, so this resets exactly when it should.
const GUARD: &str = "__driftCosmeticApplied";

/// The script for one page, or an empty string when the page needs nothing.
///
/// `csp` carries any `$csp=` directives that matched this navigation. `host` is
/// the host the rules were built for: the script does nothing on a page of
/// another site, and tells a run for this page from one for another by what it
/// carries, not by whether any run happened.
///
/// That mattered. The document-start copy is registered while the page is
/// still being requested, and a redirect (a Google result goes through
/// google.com on the way) or a registration that landed late left the *previous*
/// address's script to run on the new page. It set a plain "applied" flag, and
/// the right script, run after the load as a safety net, saw the flag and did
/// nothing: the page's own rules were never applied (an ad on Reddit stayed on
/// screen) and the ones of the page before it were.
pub fn page_script(resources: &PageResources, csp: Option<&str>, host: &str) -> String {
    if resources.css.is_empty()
        && resources.scriptlets.is_empty()
        && resources.procedural.is_empty()
        && csp.is_none()
    {
        return String::new();
    }

    let mut body = String::new();

    if let Some(csp) = csp {
        if let Ok(csp) = serde_json::to_string(csp) {
            body.push_str(&format!(
                "var m=document.createElement('meta');\
                 m.httpEquiv='Content-Security-Policy';m.content={csp};\
                 (function(n){{var r=document.head||document.documentElement;if(r){{r.appendChild(n);return;}}var o=new MutationObserver(function(){{var r=document.head||document.documentElement;if(r){{o.disconnect();r.appendChild(n);}}}});o.observe(document,{{childList:true,subtree:true}});}})(m);"
            ));
        }
    }

    if !resources.css.is_empty() {
        if let Ok(css) = serde_json::to_string(&resources.css) {
            body.push_str(&add_stylesheet_js(&css));
        }
    }

    // Each part gets its own `try`: they share one outer one, so a scriptlet
    // that threw also skipped the procedural filters after it.
    if !resources.scriptlets.is_empty() {
        body.push_str("try{");
        body.push_str(&resources.scriptlets);
        body.push_str("\n}catch(e){}\n");
    }

    let procedural = procedural::script(&resources.procedural);
    if !procedural.is_empty() {
        body.push_str("try{");
        body.push_str(&procedural);
        body.push_str("\n}catch(e){}\n");
    }

    let key = run_key(&body);
    let host = serde_json::to_string(&host.to_ascii_lowercase()).unwrap_or_else(|_| "\"\"".into());
    format!(
        "(function(){{\
           var h={host};\
           if(h){{var l=location.hostname;if(l!==h&&!l.endsWith('.'+h)){{return;}}}}\
           var g=window.{GUARD};\
           if(!g||typeof g!=='object'){{g=window.{GUARD}={{}};}}\
           if(g['{key}']){{return;}}\
           g['{key}']=1;\
           try{{{body}}}catch(e){{}}\
         }})();"
    )
}

/// What identifies one script's work: the same rules give the same key (so the
/// safety-net run after the load does nothing when the document-start run did
/// it), other rules give another.
fn run_key(body: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    body.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

/// Global the heuristic in-page scripts check before doing anything.
///
/// `generic_hide`, `video_ads` and `youtube_ads` are registered as Tauri
/// `initialization_script`s, which are fixed when the tab is created — they
/// cannot know, per navigation, whether the user has allowlisted this site or
/// turned blocking off entirely. Before this they ran everywhere,
/// unconditionally, so "allow ads on this site" left standard-size ad slots
/// hidden and pre-rolls skipped, which is exactly the state a user is trying
/// to escape when they reach for that switch.
pub const DISABLE_FLAG: &str = "__driftAdblockOff";

/// Script that switches the heuristic layer off for this page.
///
/// Runs at document-start like `page_script`, so the flag is set well before
/// the heuristic scripts do their DOM work (all of which is deferred to
/// `DOMContentLoaded` or later). `generic_hide` is the exception — it appends
/// its stylesheet synchronously — so this also removes that element outright
/// rather than relying on ordering.
pub fn disable_script() -> String {
    format!(
        "(function(){{window.{DISABLE_FLAG}=1;\
         var f=function(){{\
           var s=document.querySelectorAll('style[{GENERIC_HIDE_ATTR}]');\
           for(var i=0;i<s.length;i++){{s[i].remove();}}\
         }};f();\
         if(document.readyState==='loading'){{\
           document.addEventListener('DOMContentLoaded',f,{{once:true}});\
         }}}})();"
    )
}

/// Attribute marking the stylesheet `generic_hide` injects, so
/// `disable_script` can find and remove it.
pub const GENERIC_HIDE_ATTR: &str = "data-drift-generic-hide";

/// Expression evaluated in the page to collect every CSS class and id it
/// uses, for `AdblockEngine::generic_selectors`.
///
/// Driven from Rust via `eval_with_callback` rather than the page calling
/// out: that keeps this off the page-bridge ACL surface entirely (no new
/// command a hostile page could reach) and reuses the round trip the YouTube
/// skip poller already proved reliable in this embedding.
///
/// Capped, because the result crosses a process boundary as JSON: a
/// pathological page with tens of thousands of distinct class tokens would
/// otherwise serialize megabytes to decide which ad banners to hide.
pub const COLLECT_TOKENS_SCRIPT: &str = "\
(function(){\
  var MAX=4096,classes={},ids={},n=0;\
  var els=document.querySelectorAll('[class],[id]');\
  for(var i=0;i<els.length&&n<MAX;i++){\
    var e=els[i];\
    if(e.id){if(!ids[e.id]){ids[e.id]=1;n++;}}\
    var cl=e.classList;\
    for(var j=0;j<cl.length&&n<MAX;j++){if(!classes[cl[j]]){classes[cl[j]]=1;n++;}}\
  }\
  return JSON.stringify({classes:Object.keys(classes),ids:Object.keys(ids)});\
})()";

/// Wraps generic hiding CSS in a script that appends it to the page.
///
/// Separate from `page_script` because this arrives later by necessity — the
/// page's class/id tokens do not exist until there is a DOM to read them
/// from.
pub fn generic_css_script(css: &str) -> String {
    if css.is_empty() {
        return String::new();
    }
    let Ok(css) = serde_json::to_string(css) else {
        return String::new();
    };
    add_stylesheet_js(&css)
}

/// Statement that adds `css_json` (a JSON string literal) to the page as a
/// stylesheet.
///
/// As a constructed stylesheet (`adoptedStyleSheets`), not a `<style>` element:
/// a page with a strict `Content-Security-Policy` (Reddit, GitHub and many
/// more) forbids inline styles that carry no nonce, and the browser quietly
/// ignores an element like that. The script ran, the element was in the page,
/// and nothing was hidden -- `display` stayed `block` on every ad. A
/// constructed stylesheet is not subject to that policy. The `<style>` element
/// is the way out for an engine without it.
///
/// Put back on `DOMContentLoaded` and `load` if the page has replaced
/// `adoptedStyleSheets` in the meantime.
fn add_stylesheet_js(css_json: &str) -> String {
    format!(
        "(function(css){{\
           try{{\
             if(typeof CSSStyleSheet==='function'&&'adoptedStyleSheets' in document){{\
               var sh=new CSSStyleSheet();sh.replaceSync(css);\
               var put=function(){{if(document.adoptedStyleSheets.indexOf(sh)<0){{document.adoptedStyleSheets=document.adoptedStyleSheets.concat([sh]);}}}};\
               put();\
               document.addEventListener('DOMContentLoaded',put,{{once:true}});\
               window.addEventListener('load',put,{{once:true}});\
               return;\
             }}\
           }}catch(e){{}}\
           var s=document.createElement('style');s.textContent=css;\
           (function(n){{var r=document.head||document.documentElement;if(r){{r.appendChild(n);return;}}var o=new MutationObserver(function(){{var r=document.head||document.documentElement;if(r){{o.disconnect();r.appendChild(n);}}}});o.observe(document,{{childList:true,subtree:true}});}})(s);\
         }})({css_json});"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn resources() -> PageResources {
        PageResources::default()
    }

    #[test]
    fn empty_generic_css_produces_no_script() {
        assert!(generic_css_script("").is_empty());
    }

    #[test]
    fn generic_css_is_escaped() {
        let script = generic_css_script(r#"a[title="x"]{display:none!important}"#);
        assert!(script.contains("createElement('style')"));
        assert!(script.contains(r#"\""#), "css was not JSON-escaped");
    }

    /// A page with a strict Content-Security-Policy ignores an inline `<style>`
    /// that has no nonce, so the rules must go in as a constructed stylesheet,
    /// with the element only as a fallback for an engine without them.
    #[test]
    fn hiding_css_goes_in_as_a_constructed_stylesheet_before_a_style_element() {
        let mut r = resources();
        r.css = "shreddit-ad-post{display:none!important}".to_string();
        for script in [page_script(&r, None, "reddit.com"), generic_css_script(&r.css)] {
            let adopted = script.find("adoptedStyleSheets").expect("no constructed stylesheet");
            let element = script.find("createElement('style')").expect("no fallback");
            assert!(script.contains("replaceSync"));
            assert!(adopted < element, "the element must be the fallback, not the first choice");
        }
    }

    #[test]
    fn an_empty_page_needs_no_script() {
        assert!(page_script(&resources(), None, "example.com").is_empty());
    }

    #[test]
    fn css_is_json_escaped_rather_than_interpolated() {
        let mut r = resources();
        r.css = r#"a[href="x\"y"]{display:none!important}"#.to_string();
        let script = page_script(&r, None, "example.com");
        assert!(script.contains(r#"\"#));
        assert!(
            !script.contains("textContent=a["),
            "css was interpolated raw"
        );
    }

    #[test]
    fn the_guard_makes_a_second_run_of_the_same_script_a_noop() {
        let mut r = resources();
        r.css = ".ad{display:none!important}".to_string();
        let script = page_script(&r, None, "example.com");
        // The same rules give the same script, and so the same key.
        assert_eq!(script, page_script(&r, None, "example.com"));
        assert!(script.contains(&format!("window.{GUARD}")));
        assert!(script.contains("return;"));
    }

    /// The bug: one script's "applied" flag stopped every other script on the
    /// page. Another page's rules are another key, so each has its turn.
    #[test]
    fn a_script_for_other_rules_is_not_stopped_by_the_flag_of_another() {
        let mut first = resources();
        first.css = "a[href*=\"google\"]{display:none!important}".to_string();
        let mut second = resources();
        second.css = "shreddit-ad-post{display:none!important}".to_string();
        let a = page_script(&first, None, "google.com");
        let b = page_script(&second, None, "reddit.com");
        let key = |s: &str| s.split("g['").nth(1).and_then(|r| r.split("']").next()).unwrap().to_string();
        assert_ne!(key(&a), key(&b), "two sets of rules shared one key");
    }

    /// A script made for one site does nothing on another: the previous page's
    /// script can still be registered when the next one starts.
    #[test]
    fn a_script_runs_only_on_its_own_site() {
        let mut r = resources();
        r.css = ".ad{display:none!important}".to_string();
        let script = page_script(&r, None, "Reddit.COM");
        assert!(script.contains(r#"var h="reddit.com";"#), "host was not lower-cased");
        assert!(script.contains("l.endsWith('.'+h)"), "subdomains must be covered");
    }

    /// `$csp` rules must reach the page even when the site has no cosmetic
    /// rules at all — the two are unrelated, and an early `return` for "no
    /// CSS" would silently drop the policy.
    #[test]
    fn csp_alone_still_produces_a_script() {
        let script = page_script(&resources(), Some("script-src 'self'"), "example.com");
        assert!(script.contains("Content-Security-Policy"));
        assert!(script.contains("script-src"));
    }

    #[test]
    fn scriptlets_alone_still_produce_a_script() {
        let mut r = resources();
        r.scriptlets = "console.log(1);".to_string();
        assert!(!page_script(&r, None, "example.com").is_empty());
    }

    /// A throwing scriptlet must not prevent the CSS from having been applied
    /// or take the page's own scripts down with it.
    #[test]
    fn the_body_is_wrapped_in_a_catch() {
        let mut r = resources();
        r.css = ".ad{display:none!important}".to_string();
        assert!(page_script(&r, None, "example.com").contains("catch(e){}"));
    }
}
