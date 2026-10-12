import fs from "node:fs";
import path from "node:path";
import type { BrowserEngine } from "../engine/BrowserEngine";
import type { RequestContext } from "../engine/RequestPipeline";
import { INJECTED } from "../injected";
import { noArgs, record, str } from "../ipc/validate";
import { hostMatchesList } from "../lib/urlPolicy";
import type { Settings } from "../settings/settings";
import { COLLECT_TOKENS_SCRIPT, disableScript, genericCssScript, genericHideScript, pageScript } from "./cosmetic";
import { AdblockEngine } from "./engine";

const UI = ["chrome", "overlay", "internal"] as const;

/** How the filter syntax names a resource compared to the engine. */
const REQUEST_TYPES: Record<string, string> = {
  mainFrame: "document",
  subFrame: "subdocument",
  cspReport: "csp_report",
  webSocket: "websocket",
};
const requestType = (resourceType: string): string => REQUEST_TYPES[resourceType] ?? resourceType;

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
};

/** Reads the bundled rules: the baseline lists, the browser's own rules, and the scriptlet resources. */
export function loadBundledRules(dir: string): { trusted: string; resources: unknown[] } {
  const read = (name: string) => fs.readFileSync(path.join(dir, name), "utf8");
  const trusted = `${read("filters-baseline.txt")}\n${read("custom-rules.txt")}`;
  let resources: unknown[] = [];
  try {
    const parsed: unknown = JSON.parse(read("adblock-resources.json"));
    if (Array.isArray(parsed)) resources = parsed;
  } catch (e) {
    console.error("adblock resources unreadable:", e);
  }
  return { trusted, resources };
}

/**
 * Ad blocking: request blocking and redirects through the request pipeline, cosmetic filtering and
 * the heuristic page scripts through the page bridge, and the commands behind the toolbar badge and
 * the tracker dashboard. Port of src-tauri/src/adblock + commands/adblock.rs.
 */
export function installAdblock(engine: BrowserEngine, settings: () => Settings, assetsDir: string, extraRules = ""): AdblockEngine {
  const adblock = new AdblockEngine();
  try {
    const { trusted, resources } = loadBundledRules(assetsDir);
    adblock.setBundledResources(resources);
    adblock.replaceRules({ trusted: `${trusted}\n${extraRules}`, untrusted: "" });
  } catch (e) {
    console.error("adblock rules failed to load; ads are not blocked:", e);
  }

  const active = (topUrl: string): boolean => {
    const s = settings();
    if (!s.adblockEnabled) return false;
    const host = hostOf(topUrl);
    return !(host && hostMatchesList(s.adblockAllowlist, host));
  };

  // Count changes reach the toolbar a moment later, not once per blocked request.
  const pending = new Set<string>();
  const announce = (tabId: string) => {
    if (pending.has(tabId)) return;
    pending.add(tabId);
    setTimeout(() => {
      pending.delete(tabId);
      const windowId = engine.tabs.windowIdOf(tabId);
      if (windowId) engine.windows.get(windowId)?.send("adblock-count-changed", { id: tabId, tabCount: adblock.tabBlockedCount(tabId), total: adblock.blockedCount() });
    }, 150);
  };

  engine.requests.onBeforeRequest((req: RequestContext) => {
    if (req.isMainFrame || !/^(https?|wss?):/i.test(req.url)) return undefined;
    if (!active(req.documentUrl)) return undefined;
    const tab = req.webContents ? engine.tabs.tabOf(req.webContents) : undefined;
    const tabId = tab?.id ?? null;
    const verdict = adblock.checkRequest(req.url, req.documentUrl || req.url, requestType(req.resourceType), req.method, tabId);
    if (verdict.kind === "allow") return undefined;
    if (tabId) announce(tabId);
    return verdict.kind === "redirect" ? { redirectURL: verdict.dataUrl } : { cancel: true };
  });

  engine.tabs.on("created", (tab) => {
    if (tab.incognito) adblock.markPrivate(tab.id);
  });
  engine.tabs.on("closed", (id) => adblock.forgetTab(id));
  // A new page starts counting from nothing.
  engine.tabs.on("navigated", (tab, _w, e) => {
    if (e.inPage) return;
    adblock.resetTabCount(tab.id);
    announce(tab.id);
  });

  // Scripts every page gets before it loads. The page handler below sets `__driftAdblockOff`
  // when the site is allowlisted or blocking is off.
  const boot = `(function(){if(!/^https?:$/.test(location.protocol)){return;}
  var call=function(cmd,args){try{return window.__TAURI__.core.invoke("plugin:page-bridge|"+cmd,args);}catch(e){}};
  call("adblock_page",{url:location.href});
  if(window!==window.top){return;}
  var generic=function(){try{var t=JSON.parse(${COLLECT_TOKENS_SCRIPT});call("adblock_generic",{url:location.href,classes:t.classes,ids:t.ids});}catch(e){}};
  if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",generic,{once:true});}else{generic();}
})();`;
  engine.scripts.provide("adblock", () => (settings().adblockEnabled ? boot : null));
  engine.scripts.provide("adblock-generic-hide", () => (settings().adblockEnabled ? genericHideScript() : null));
  engine.scripts.provide("adblock-youtube", () => (settings().adblockEnabled ? INJECTED.youtubeAdsBlock : null));
  engine.scripts.provide("adblock-video-ads", () => (settings().adblockEnabled ? INJECTED.videoAdsSkip : null));
  engine.scripts.provide("adblock-cookie-banners", () => (settings().adblockEnabled ? INJECTED.cookieBannersUnlock : null));

  engine.scripts.handle("adblock_page", async (ctx, args, from) => {
    const url = str(args.url, 4096);
    if (!/^https?:\/\//i.test(url)) return;
    const top = engine.tabs.get(ctx.tabId)?.url ?? url;
    if (!active(top)) return void (await from.evaluate(disableScript()));
    const host = hostOf(url);
    if (!host) return;
    const script = pageScript(adblock.pageResources(url), host);
    if (script !== "") await from.evaluate(script);
  });

  engine.scripts.handle("adblock_generic", async (ctx, args, from) => {
    const url = str(args.url, 4096);
    const top = engine.tabs.get(ctx.tabId)?.url ?? url;
    if (!from.isTop || !/^https?:\/\//i.test(url) || !active(top)) return;
    const tokens = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length <= 200).slice(0, 4096) : []);
    const css = adblock.genericSelectors(url, tokens(args.classes), tokens(args.ids));
    const script = genericCssScript(css);
    if (script !== "") await from.evaluate(script);
  });

  engine.commands.register("get_blocked_count", { allow: UI, validate: noArgs, handler: () => adblock.blockedCount() });
  engine.commands.register("get_tab_blocked_count", { allow: UI, validate: (raw) => ({ id: str(record(raw).id, 64) }), handler: (a) => adblock.tabBlockedCount(a.id) });
  engine.commands.register("get_tab_blocked_hosts", { allow: UI, validate: (raw) => ({ id: str(record(raw).id, 64) }), handler: (a) => adblock.tabBlockedHosts(a.id, 12) });
  engine.commands.register("get_adblock_site_stats", { allow: UI, validate: noArgs, handler: () => adblock.siteStatsList(50) });
  engine.commands.register("clear_adblock_stats", {
    allow: UI,
    validate: noArgs,
    handler: () => {
      adblock.clearStats();
      engine.broadcast("adblock-count-changed", { id: "", tabCount: 0, total: 0 });
    },
  });
  return adblock;
}
