import { INJECTED } from "../injected";
import type { PageResources } from "./engine";

// Port of src-tauri/src/adblock/{cosmetic,generic_hide}.rs: the scripts that apply cosmetic
// filtering to a page.

/** Marker making a second run of the same script a no-op, kept per page (a navigation gets a fresh global). */
const GUARD = "__driftCosmeticApplied";
/** Global the heuristic in-page scripts check before they do anything. */
export const DISABLE_FLAG = "__driftAdblockOff";
/** Attribute marking the stylesheet the generic hiding adds, so the disable script can remove it. */
export const GENERIC_HIDE_ATTR = "data-drift-generic-hide";

/**
 * Statement adding CSS to the page as a constructed stylesheet (not a `<style>` element, which a
 * strict Content-Security-Policy ignores); the element is the fallback for an engine without them.
 */
function addStylesheetJs(css: string): string {
  return (
    `(function(css){try{if(typeof CSSStyleSheet==='function'&&'adoptedStyleSheets' in document){` +
    `var sh=new CSSStyleSheet();sh.replaceSync(css);` +
    `var put=function(){if(document.adoptedStyleSheets.indexOf(sh)<0){document.adoptedStyleSheets=document.adoptedStyleSheets.concat([sh]);}};` +
    `put();document.addEventListener('DOMContentLoaded',put,{once:true});window.addEventListener('load',put,{once:true});return;}}catch(e){}` +
    `var s=document.createElement('style');s.textContent=css;` +
    `(function(n){var r=document.head||document.documentElement;if(r){r.appendChild(n);return;}var o=new MutationObserver(function(){var r=document.head||document.documentElement;if(r){o.disconnect();r.appendChild(n);}});o.observe(document,{childList:true,subtree:true});})(s);` +
    `})(${JSON.stringify(css)});`
  );
}

/** Same rules give the same key, other rules another (FNV-1a plus the length). */
function runKey(body: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < body.length; i++) h = Math.imul(h ^ body.charCodeAt(i), 0x01000193) >>> 0;
  return `${h.toString(16)}-${body.length}`;
}

export function proceduralScript(filters: readonly string[]): string {
  const payload: unknown[] = [];
  for (const f of filters) {
    try {
      payload.push(JSON.parse(f));
    } catch {
      /* a filter the engine could not encode */
    }
  }
  return payload.length === 0 ? "" : `${INJECTED.proceduralInterpreter}\n__driftProcedural(${JSON.stringify(payload)});`;
}

/**
 * The one script that applies all cosmetic filtering to a page, or "" when the page needs nothing.
 * `host` is the site the rules were built for: on a page of another site the script does nothing,
 * and a run for other rules is told from one for these by its key.
 */
export function pageScript(resources: PageResources, host: string): string {
  if (resources.css === "" && resources.scriptlets === "" && resources.procedural.length === 0) return "";
  let body = "";
  if (resources.css !== "") body += addStylesheetJs(resources.css);
  // Each part has its own `try`, so a scriptlet that throws does not skip the procedural filters.
  if (resources.scriptlets !== "") body += `try{${resources.scriptlets}\n}catch(e){}\n`;
  const procedural = proceduralScript(resources.procedural);
  if (procedural !== "") body += `try{${procedural}\n}catch(e){}\n`;
  const key = runKey(body);
  return (
    `(function(){var h=${JSON.stringify(host.toLowerCase())};` +
    `if(h){var l=location.hostname;if(l!==h&&!l.endsWith('.'+h)){return;}}` +
    `var g=window.${GUARD};if(!g||typeof g!=='object'){g=window.${GUARD}={};}` +
    `if(g['${key}']){return;}g['${key}']=1;try{${body}}catch(e){}})();`
  );
}

/** Switches the heuristic layer (generic ad sizes, video ads, YouTube) off for a page. */
export function disableScript(): string {
  return (
    `(function(){window.${DISABLE_FLAG}=1;` +
    `var f=function(){var s=document.querySelectorAll('style[${GENERIC_HIDE_ATTR}]');for(var i=0;i<s.length;i++){s[i].remove();}};f();` +
    `if(document.readyState==='loading'){document.addEventListener('DOMContentLoaded',f,{once:true});}})();`
  );
}

/** Expression collecting the classes and ids a page uses, for the engine's generic hiding rules. */
export const COLLECT_TOKENS_SCRIPT =
  `(function(){var MAX=4096,classes={},ids={},n=0;var els=document.querySelectorAll('[class],[id]');` +
  `for(var i=0;i<els.length&&n<MAX;i++){var e=els[i];if(e.id){if(!ids[e.id]){ids[e.id]=1;n++;}}var cl=e.classList;` +
  `for(var j=0;j<cl.length&&n<MAX;j++){if(!classes[cl[j]]){classes[cl[j]]=1;n++;}}}` +
  `return JSON.stringify({classes:Object.keys(classes),ids:Object.keys(ids)});})()`;

export function genericCssScript(css: string): string {
  return css === "" ? "" : addStylesheetJs(css);
}

const STANDARD_AD_SIZES: readonly (readonly [number, number])[] = [
  [300, 250], [336, 280], [728, 90], [970, 250], [970, 90], [320, 50], [320, 100], [300, 600], [160, 600],
  [468, 60], [234, 60], [120, 600], [240, 400], [250, 250], [200, 200], [180, 150], [125, 125], [88, 31],
];
// Flash is dead: any reference to it is an ad or legacy content, and the leftover placeholder box should go too.
const FLASH_SELECTORS = 'object[type*="shockwave-flash"],embed[type*="shockwave-flash"],object[data*=".swf"],embed[src*=".swf"]';

let genericHide: string | null = null;
/** Hides elements with the standard IAB ad sizes in their width/height attributes. */
export function genericHideScript(): string {
  if (genericHide !== null) return genericHide;
  const sizes = STANDARD_AD_SIZES.flatMap(([w, h]) => ["img", "iframe", "embed", "object"].map((tag) => `${tag}[width="${w}"][height="${h}"]`));
  const css = `${sizes.join(",")},${FLASH_SELECTORS}{display:none!important}`;
  genericHide =
    `(function(){if(window.${DISABLE_FLAG}){return;}var s=document.createElement('style');` +
    `s.setAttribute(${JSON.stringify(GENERIC_HIDE_ATTR)},'');s.textContent=${JSON.stringify(css)};` +
    `(function(n){var r=document.head||document.documentElement;if(r){r.appendChild(n);return;}var o=new MutationObserver(function(){var r=document.head||document.documentElement;if(r){o.disconnect();r.appendChild(n);}});o.observe(document,{childList:true,subtree:true});})(s);})();`;
  return genericHide;
}
