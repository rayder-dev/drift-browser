// @vitest-environment node
import { describe, expect, it } from "vitest";
import { pushMediaScript } from "./media";
import { mayBeSuspended, restoreScript } from "./suspension";

const idle = { active: false, suspended: false, pinned: false, audible: false, dirty: false, disabled: false };

describe("which tabs may sleep", () => {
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

describe("media settings script", () => {
  it("passes null when the page's own value is wanted", () => {
    expect(pushMediaScript({ rate: null, volume: 0.5 })).toBe("window.__driftMedia&&(window.__driftMedia.setRate(null),window.__driftMedia.setVolume(0.5));");
  });
});
