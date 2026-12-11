import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { BrowserEngine } from "../engine/BrowserEngine";
import type { RequestContext } from "../engine/RequestPipeline";
import { INJECTED } from "../injected";
import { noArgs, record, str } from "../ipc/validate";
import { normalizeHost } from "../lib/hosts";
import { hostMatchesList } from "../lib/urlPolicy";
import type { Settings } from "../settings/settings";
import { COLLECT_TOKENS_SCRIPT, disableScript, genericCssScript, genericHideScript, pageScript } from "./cosmetic";
import { AdblockEngine } from "./engine";
import { CHECK_EVERY_MS, fetchLists, isDue, lastUpdate, readFetchedLists } from "./updater";
import { fetchRedirectResources, mergeResources, readFetchedResources, resourcesDue } from "./redirectResources";

const UI = ["chrome", "overlay", "internal"] as const;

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

export function loadBundledRules(dir: string, fetchedLists?: string | null): { trusted: string; untrusted: string; resources: unknown[] } {
  const read = (name: string) => fs.readFileSync(path.join(dir, name), "utf8");
  const trusted = fetchedLists ? read("custom-rules.txt") : `${read("filters-baseline.txt")}\n${read("custom-rules.txt")}`;
  const untrusted = fetchedLists ?? "";
  let resources: unknown[] = [];
  try {
    const parsed: unknown = JSON.parse(read("adblock-resources.json"));
    if (Array.isArray(parsed)) resources = parsed;
  } catch (e) {
    console.error("adblock resources unreadable:", e);
  }
  return { trusted, untrusted, resources };
}

function cacheKey(dir: string, extraRules: string): string {
  const stat = (name: string) => {
    const s = fs.statSync(path.join(dir, name));
    return `${name}:${s.size}:${Math.round(s.mtimeMs)}`;
  };
  let version = "";
  try {
    version = (JSON.parse(fs.readFileSync(path.join(path.dirname(require.resolve("adblock-rs")), "package.json"), "utf8")) as { version?: string }).version ?? "";
  } catch {
    void 0;
  }
  return [stat("filters-baseline.txt"), stat("custom-rules.txt"), `extra:${createHash("sha1").update(extraRules).digest("hex")}`, `adblock-rs:${version}`].join("|");
}

function readCache(file: string, key: string): ArrayBuffer | null {
  try {
    if (fs.readFileSync(`${file}.key`, "utf8") !== key) return null;
    const bytes = fs.readFileSync(file);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  } catch {
    return null;
  }
}

function writeCache(file: string, key: string, data: ArrayBuffer | null): void {
  if (!data) return;
  try {
    fs.rmSync(`${file}.key`, { force: true });
    fs.writeFileSync(file, Buffer.from(data));
    fs.writeFileSync(`${file}.key`, key);
  } catch (e) {
    console.warn("adblock cache not saved:", e);
  }
}

export function installAdblock(
  engine: BrowserEngine,
  settings: () => Settings,
  assetsDir: string,
  extraRules = "",
  cachePath?: string,
  updates?: { dir: string; fetchBytes: (url: string) => Promise<Buffer> },
): AdblockEngine {
  const adblock = new AdblockEngine();
  try {
    const read = (name: string) => fs.readFileSync(path.join(assetsDir, name), "utf8");
    let resources: unknown[] = [];
    try {
      const parsed: unknown = JSON.parse(read("adblock-resources.json"));
      if (Array.isArray(parsed)) resources = parsed;
    } catch (e) {
      console.error("adblock resources unreadable:", e);
    }
    adblock.setBundledResources(updates ? mergeResources(resources, readFetchedResources(updates.dir)) : resources);
    const fetchedLists = updates ? readFetchedLists(updates.dir) : null;
    const key = cachePath ? `${cacheKey(assetsDir, extraRules)}|lists:${fetchedLists && updates ? lastUpdate(updates.dir) : 0}` : "";
    const cached = cachePath ? readCache(cachePath, key) : null;
    if (!(cached && adblock.restore(cached))) {
      const { trusted, untrusted } = loadBundledRules(assetsDir, fetchedLists);
      adblock.replaceRules({ trusted: `${trusted}\n${extraRules}`, untrusted });
      if (cachePath) setTimeout(() => writeCache(cachePath, key, adblock.serialize()), 3000).unref();
    }
  } catch (e) {
    console.error("adblock rules failed to load; ads are not blocked:", e);
  }

  if (updates) {
    const fetchText = async (url: string): Promise<string> => (await updates.fetchBytes(url)).toString("utf8");
    const refreshResources = async (): Promise<void> => {
      if (!resourcesDue(updates.dir, Date.now())) return;
      try {
        if (!(await fetchRedirectResources(updates.dir, updates.fetchBytes, AdblockEngine.assembleUboResources, Date.now()))) return;
        const bundled = loadBundledRules(assetsDir).resources;
        adblock.setBundledResources(mergeResources(bundled, readFetchedResources(updates.dir)));
        adblock.installExtraResources([]);
      } catch (e) {
        console.warn("adblock resources not updated:", e);
      }
    };
    const refreshLists = async (): Promise<void> => {
      if (!isDue(updates.dir, Date.now())) return;
      try {
        if (!(await fetchLists(updates.dir, fetchText, Date.now()))) return;
        const lists = readFetchedLists(updates.dir);
        if (!lists) return;
        const { trusted, untrusted } = loadBundledRules(assetsDir, lists);
        adblock.replaceRules({ trusted: `${trusted}\n${extraRules}`, untrusted });
        if (cachePath) writeCache(cachePath, `${cacheKey(assetsDir, extraRules)}|lists:${lastUpdate(updates.dir)}`, adblock.serialize());
      } catch (e) {
        console.warn("adblock lists not updated:", e);
      }
    };
    const refresh = async (): Promise<void> => {
      if (!settings().adblockAutoUpdate) return;
      await refreshLists();
      await refreshResources();
    };
    setTimeout(() => void refresh(), 45_000).unref();
    setInterval(() => void refresh(), CHECK_EVERY_MS).unref();
  }

  const active = (topUrl: string): boolean => {
    const s = settings();
    if (!s.adblockEnabled) return false;
    const host = hostOf(topUrl);
    return !(host && hostMatchesList(s.adblockAllowlist, host));
  };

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
  engine.tabs.on("navigated", (tab, _w, e) => {
    if (e.inPage) return;
    adblock.resetTabCount(tab.id);
    announce(tab.id);
  });

  const boot = `(function(){if(!/^https?:$/.test(location.protocol)){return;}
  var call=function(cmd,args){try{return window.__DRIFT__.core.invoke("plugin:page-bridge|"+cmd,args);}catch(e){}};
  call("adblock_page",{url:location.href});
  if(window!==window.top){return;}
  // The classes and ids are asked about as the page changes, not once: an element a script adds later (a banner put in
  // after load) has a class the rules know, and was left showing. Only the ones not yet asked about are sent, at most
  // once in 800 ms, and a page that keeps changing is looked at forty times at most.
  var sentC={},sentI={},scheduled=0,lastRun=0,runs=0;
  var generic=function(){scheduled=0;lastRun=Date.now();try{var t=JSON.parse(${COLLECT_TOKENS_SCRIPT});var c=t.classes.filter(function(x){return !sentC[x];}),d=t.ids.filter(function(x){return !sentI[x];});if(!c.length&&!d.length){return;}c.forEach(function(x){sentC[x]=1;});d.forEach(function(x){sentI[x]=1;});call("adblock_generic",{url:location.href,classes:c,ids:d});}catch(e){}};
  var later=function(){if(scheduled||runs>=40){return;}runs++;scheduled=setTimeout(generic,Math.max(100,800-(Date.now()-lastRun)));};
  var watch=function(){generic();if(window.MutationObserver){new MutationObserver(later).observe(document,{childList:true,subtree:true,attributes:true,attributeFilter:["class","id"]});}};
  if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",watch,{once:true});}else{watch();}
  // A page that will not work with the blocker on says so on a big layer over itself ("please turn off your ad blocker").
  // Looked for after it has had time to run its check; one report per page.
  var told=false;
  var WALL=/ad[\\s-]?block|ad[\\s-]?blocking|блокировщик[а-я]*\\s+реклам|отключ[а-я]+\\s+(блокировщик|adblock)|(disable|turn off|pause|whitelist|allow)[^.]{0,40}(ad[\\s-]?block|\\bads\\b)|реклам[а-я]*\\s+заблокирован/i;
  var wall=function(){if(told||window.__driftAdblockOff||!document.body){return;}try{var vw=innerWidth,vh=innerHeight,els=document.querySelectorAll("body *"),n=Math.min(els.length,3000);for(var i=0;i<n;i++){var e=els[i],cs=getComputedStyle(e);if(cs.position!=="fixed"&&cs.position!=="absolute"){continue;}if(cs.display==="none"||cs.visibility==="hidden"){continue;}var r=e.getBoundingClientRect();if(r.width<vw*0.5||r.height<vh*0.3){continue;}var tx=e.innerText||"";if(tx.length>1500||tx.length<20){continue;}if(WALL.test(tx)){told=true;call("adblock_wall",{url:location.href});return;}}}catch(e){}};
  if(window===window.top){[1500,4000,8000].forEach(function(ms){setTimeout(wall,ms);});}
})();`;
  engine.scripts.provide("adblock", () => (settings().adblockEnabled ? boot : null));
  engine.scripts.provide("adblock-generic-hide", () => (settings().adblockEnabled ? genericHideScript() : null));
  const unlessAllowed = (script: string): string => {
    const list = settings().adblockAllowlist.map(normalizeHost).filter((h) => h !== "");
    if (list.length === 0) return script;
    return (
      "(function(){var L=" + JSON.stringify(list) + ";var h=location.hostname.toLowerCase().replace(/^www\\./,'');" +
      "for(var i=0;i<L.length;i++){if(h===L[i]||h.slice(-L[i].length-1)==='.'+L[i]){window.__driftAdblockOff=1;return;}}\n" +
      script +
      "\n})();"
    );
  };
  engine.scripts.provide("adblock-feed-cards", () => (settings().adblockEnabled ? unlessAllowed(INJECTED.feedAdCards) : null));
  engine.scripts.provide("adblock-youtube", () => (settings().adblockEnabled ? unlessAllowed(INJECTED.youtubeAdsBlock) : null));
  engine.scripts.provide("adblock-video-ads", () => (settings().adblockEnabled ? unlessAllowed(INJECTED.videoAdsSkip) : null));
  engine.scripts.provide("adblock-cookie-banners", () => (settings().adblockEnabled ? unlessAllowed(INJECTED.cookieBannersUnlock) : null));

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

  engine.scripts.handle("adblock_wall", (ctx, _args, from) => {
    if (!from.isTop) return;
    const url = engine.tabs.get(ctx.tabId)?.url ?? "";
    if (!active(url)) return;
    const host = hostOf(url);
    if (host) engine.windows.get(ctx.windowId)?.send("adblock-wall", { tabId: ctx.tabId, host });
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
