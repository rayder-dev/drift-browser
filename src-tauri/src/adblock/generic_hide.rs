use std::sync::OnceLock;

/// Supplementary, list-independent ad hiding: standard IAB ad-unit
/// dimensions (300x250 "medium rectangle", 728x90 "leaderboard", 468x60
/// "full banner", etc.) are a strong generic signal for "this is an ad slot"
/// regardless of which domain serves it — real ad blockers use this as a
/// fallback layer alongside list-based blocking, since brand-new/self-hosted
/// ad creatives won't be in any blocklist yet by domain/URL pattern. Matched
/// via the `width`/`height` HTML attributes ad tags conventionally set
/// (not inline CSS, which cosmetic filtering already handles separately).
///
/// Injected at document-start (before page scripts run) so it applies even
/// to elements the page hasn't rendered yet — CSS attribute selectors stay
/// live, so this also catches ad slots inserted after the fact.
const STANDARD_AD_SIZES: &[(u32, u32)] = &[
    (300, 250),
    (336, 280),
    (728, 90),
    (970, 250),
    (970, 90),
    (320, 50),
    (320, 100),
    (300, 600),
    (160, 600),
    (468, 60),
    (234, 60),
    (120, 600),
    (240, 400),
    (250, 250),
    (200, 200),
    (180, 150),
    (125, 125),
    (88, 31),
];

/// Flash (`.swf`) is dead technology — nothing legitimate embeds it in a
/// modern page, so any reference to it is an unambiguous ad/legacy-content
/// signal safe to hide outright. Needed because blocking the `.swf` request
/// at the network level (already handled by the regular rule lists) still
/// leaves the `<object>`/`<embed>` element's native "plugin not supported"
/// placeholder box taking up visible space — this collapses that box too.
const FLASH_SELECTORS: &str = "\
object[type*=\"shockwave-flash\"],\
embed[type*=\"shockwave-flash\"],\
object[data*=\".swf\"],\
embed[src*=\".swf\"]";

/// Built once and reused. The output depends only on the two constants
/// above, but this is called from `attach_tab_webview` for every tab that
/// gets created (and every suspended tab that gets resumed), and it was
/// rebuilding all 72 size selectors plus the surrounding script text from
/// scratch each time for an identical result.
static SCRIPT: OnceLock<String> = OnceLock::new();

pub fn script() -> &'static str {
    SCRIPT.get_or_init(build_script)
}

fn build_script() -> String {
    let size_selectors: String = STANDARD_AD_SIZES
        .iter()
        .flat_map(|(w, h)| {
            ["img", "iframe", "embed", "object"]
                .iter()
                .map(move |tag| format!("{tag}[width=\"{w}\"][height=\"{h}\"]"))
        })
        .collect::<Vec<_>>()
        .join(",");

    let selectors = format!("{size_selectors},{FLASH_SELECTORS}");

    format!(
        "(function(){{\
           if(window.{flag}){{return;}}\
           var s=document.createElement('style');\
           s.setAttribute({attr:?},'');\
           s.textContent={css:?};\
           (function(n){{var r=document.head||document.documentElement;if(r){{r.appendChild(n);return;}}var o=new MutationObserver(function(){{var r=document.head||document.documentElement;if(r){{o.disconnect();r.appendChild(n);}}}});o.observe(document,{{childList:true,subtree:true}});}})(s);\
         }})();",
        flag = crate::adblock::cosmetic::DISABLE_FLAG,
        attr = crate::adblock::cosmetic::GENERIC_HIDE_ATTR,
        css = format!("{selectors}{{display:none!important}}")
    )
}
