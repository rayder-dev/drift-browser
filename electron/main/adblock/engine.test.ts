// @vitest-environment node
import path from "node:path";
import { describe, expect, it } from "vitest";
import { pageScript, disableScript, genericHideScript, genericCssScript } from "./cosmetic";
import { AdblockEngine, proceduralAsCss, recordBlock } from "./engine";
import { loadBundledRules } from "./index";

const RULES = ["||ads.test^", "||redir.test/p.js$script,redirect=noopjs", "@@||ads.test/ok^", "other.test##.banner", "example.com##.promo:has-text(Sponsored)", "example.org##.x:style(color: red)"].join("\n");

function engineWith(rules = RULES): AdblockEngine {
  const e = new AdblockEngine();
  e.setBundledResources([{ name: "noopjs", aliases: [], kind: { mime: "application/javascript" }, content: Buffer.from("(function(){})();").toString("base64") }]);
  e.replaceRules({ trusted: rules, untrusted: "" });
  return e;
}

describe("requests", () => {
  it("blocks a listed host, allows the exception and everything else, and counts", () => {
    const e = engineWith();
    expect(e.checkRequest("https://ads.test/a.js", "https://site.test/", "script", "GET", "t1").kind).toBe("block");
    expect(e.checkRequest("https://ads.test/ok", "https://site.test/", "script", "GET", "t1").kind).toBe("allow");
    expect(e.checkRequest("https://fine.test/a.js", "https://site.test/", "script", "GET", "t1").kind).toBe("allow");
    expect(e.blockedCount()).toBe(1);
    expect(e.tabBlockedCount("t1")).toBe(1);
    expect(e.tabBlockedHosts("t1", 5)).toEqual([{ host: "ads.test", count: 1 }]);
  });
  it("answers a redirect rule with the replacement resource", () => {
    const v = engineWith().checkRequest("https://redir.test/p.js", "https://site.test/", "script", "GET", null);
    expect(v.kind).toBe("redirect");
  });
  it("without rules everything is allowed", () => {
    expect(new AdblockEngine().checkRequest("https://ads.test/a.js", "https://s.test/", "script", "GET", null).kind).toBe("allow");
  });
  it("private tabs count for the tab but leave no site statistics", () => {
    const e = engineWith();
    e.markPrivate("p1");
    e.checkRequest("https://ads.test/a.js", "https://site.test/", "script", "GET", "p1");
    expect(e.tabBlockedCount("p1")).toBe(1);
    expect(e.siteStatsList(10)).toEqual([]);
    e.checkRequest("https://ads.test/a.js", "https://site.test/", "script", "GET", "t2");
    expect(e.siteStatsList(10)).toEqual([{ site: "site.test", total: 1, topTrackers: [{ host: "ads.test", count: 1 }] }]);
    e.resetTabCount("t2");
    expect(e.tabBlockedCount("t2")).toBe(0);
    e.clearStats();
    expect(e.blockedCount()).toBe(0);
  });
});

describe("statistics are bounded", () => {
  it("keeps at most 500 sites and 100 trackers per site", () => {
    const stats = new Map<string, Map<string, number>>();
    for (let i = 0; i < 600; i++) recordBlock(stats, `s${i}.test`, "t.test");
    expect(stats.size).toBe(500);
    for (let i = 0; i < 150; i++) recordBlock(stats, "s599.test", `t${i}.test`);
    expect(stats.get("s599.test")!.size).toBe(100);
  });
});

describe("cosmetic", () => {
  it("hides by CSS, folds style actions into CSS and leaves the text filter for the interpreter", () => {
    const e = engineWith();
    const plain = e.pageResources("https://other.test/");
    expect(plain.css).toContain(".banner");
    expect(plain.procedural).toEqual([]);
    expect(e.pageResources("https://example.com/").procedural.length).toBe(1);
    expect(e.pageResources("https://example.org/").css).toContain(".x{color: red}");
  });
  it("proceduralAsCss only accepts a plain selector with a style action", () => {
    expect(proceduralAsCss(JSON.stringify({ selector: [{ type: "css-selector", arg: ".a" }], action: { type: "style", arg: "color:red" } }))).toEqual({ selector: ".a", style: "color:red" });
    expect(proceduralAsCss(JSON.stringify({ selector: [{ type: "has-text", arg: "x" }] }))).toBeNull();
    expect(proceduralAsCss("not json")).toBeNull();
  });
  it("the page script is empty with nothing to do, guarded by host, and escapes the CSS", () => {
    expect(pageScript({ css: "", scriptlets: "", procedural: [] }, "a.test")).toBe("");
    const s = pageScript({ css: 'a[href="x"]{display:none!important}', scriptlets: "", procedural: [] }, "A.Test");
    expect(s).toContain('var h="a.test"');
    expect(s).toContain("adoptedStyleSheets");
    expect(s).toContain('\\"x\\"');
    expect(s).toBe(pageScript({ css: 'a[href="x"]{display:none!important}', scriptlets: "", procedural: [] }, "A.Test"));
  });
  it("other rules get another key", () => {
    const key = (css: string) => /g\['([^']+)'\]/.exec(pageScript({ css, scriptlets: "", procedural: [] }, "a.test"))![1];
    expect(key(".a{display:none}")).not.toBe(key(".b{display:none}"));
  });
  it("scriptlets and the interpreter each sit in their own try", () => {
    const s = pageScript({ css: "", scriptlets: "boom();", procedural: [JSON.stringify({ selector: [{ type: "has-text", arg: "x" }] })] }, "a.test");
    expect(s).toContain("try{boom();");
    expect(s).toContain("__driftProcedural(");
  });
  it("the helper scripts mention the flag and the generic css goes in as a stylesheet", () => {
    expect(disableScript()).toContain("__driftAdblockOff");
    expect(genericHideScript()).toContain('[width=\\"300\\"][height=\\"250\\"]');
    expect(genericCssScript("")).toBe("");
    expect(genericCssScript(".z{display:none}")).toContain("replaceSync");
  });
});

describe("fetched lists", () => {
  it("block and hide like the bundled ones but may not use the scriptlets reserved for trusted lists", () => {
    const resources = loadBundledRules(path.resolve("electron/assets/adblock")).resources;
    const list = [
      "||fetched-ads.example^",
      "example.com##+js(trusted-set-cookie, fetchedMarkerFlag, 1)",
      "example.com##+js(set-constant, plainMarkerFlag, false)",
      "example.com##.fetched-banner",
      "",
    ].join("\n");
    const { trusted, untrusted } = loadBundledRules(path.resolve("electron/assets/adblock"), list);
    expect(trusted).not.toContain("fetched-ads.example");
    expect(untrusted).toBe(list);
    const e = new AdblockEngine();
    e.setBundledResources(resources);
    e.replaceRules({ trusted, untrusted });
    expect(e.checkRequest("https://fetched-ads.example/a.js", "https://news.test/", "script", "GET", null).kind).not.toBe("allow");
    const page = e.pageResources("https://example.com/");
    expect(page.css).toContain(".fetched-banner");
    expect(page.scriptlets).not.toContain("fetchedMarkerFlag");
    expect(page.scriptlets).toContain("plainMarkerFlag");
    const shipped = new AdblockEngine();
    shipped.setBundledResources(resources);
    shipped.replaceRules({ trusted: list, untrusted: "" });
    expect(shipped.pageResources("https://example.com/").scriptlets).toContain("fetchedMarkerFlag");
  });
});

describe("bundled rules", () => {
  it("load, build an engine and block a well-known tracker", () => {
    const { trusted, resources } = loadBundledRules(path.resolve("electron/assets/adblock"));
    expect(resources.length).toBeGreaterThan(50);
    const e = new AdblockEngine();
    e.setBundledResources(resources);
    e.replaceRules({ trusted, untrusted: "" });
    expect(e.checkRequest("https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js", "https://news.test/", "script", "GET", null).kind).not.toBe("allow");
    expect(e.checkRequest("https://news.test/app.js", "https://news.test/", "script", "GET", null).kind).toBe("allow");
  });
});
