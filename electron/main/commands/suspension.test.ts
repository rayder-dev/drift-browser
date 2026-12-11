// @vitest-environment node
import { describe, expect, it } from "vitest";
import { pushMediaScript } from "./media";
import { mayBeSuspended, restoreScript, samePage, tabMemoryShares } from "./suspension";

const idle = { active: false, suspended: false, pinned: false, audible: false, dirty: false, disabled: false, floating: false };

describe("which tabs may sleep", () => {
  it("a tab whose video is in a floating window may not, even paused", () => {
    expect(mayBeSuspended({ ...idle, floating: true })).toBe(false);
  });

  it("an ordinary background tab may", () => {
    expect(mayBeSuspended(idle)).toBe(true);
  });
  it.each(["active", "suspended", "pinned", "audible", "dirty", "disabled"] as const)("a tab that is %s may not", (key) => {
    expect(mayBeSuspended({ ...idle, [key]: true })).toBe(false);
  });
});

describe("restoring a woken page", () => {
  it("is valid JavaScript carrying the saved position", () => {
    const js = restoreScript('{"scrollY":700,"scrollX":0,"formValues":[["q","hi","value"]]}');
    expect(() => new Function(js)).not.toThrow();
    expect(js).toContain('"scrollY":700');
  });
  it("a snapshot that is not JSON restores nothing and cannot inject code", () => {
    const js = restoreScript("1); alert(1); (");
    expect(js).toContain("snapshot = null");
    expect(js).not.toContain("alert(1)");
  });
});

describe("whose state a woken page gets", () => {
  it("the page it was saved from, whatever its query or fragment", () => {
    expect(samePage("https://a.test/form?x=1", "https://a.test/form#top")).toBe(true);
  });
  it("not another site or another page", () => {
    expect(samePage("https://a.test/form", "https://b.test/form")).toBe(false);
    expect(samePage("https://a.test/form", "https://a.test/other")).toBe(false);
    expect(samePage("https://a.test/form", "about:blank")).toBe(false);
  });
});

describe("memory the tabs hold", () => {
  it("counts a shared process once and splits it among its tabs", () => {
    const { total, share } = tabMemoryShares(new Map([["a", 1], ["b", 1], ["c", 2], ["d", undefined]]), new Map([[1, 900], [2, 100]]));
    expect(total).toBe(1000);
    expect(share.get("a")).toBe(450);
    expect(share.get("c")).toBe(100);
    expect(share.has("d")).toBe(false);
  });
});

describe("media settings script", () => {
  it("passes null when the page's own value is wanted", () => {
    expect(pushMediaScript({ rate: null, volume: 0.5 })).toBe("window.__driftMedia&&(window.__driftMedia.setRate(null),window.__driftMedia.setVolume(0.5));");
  });
});
