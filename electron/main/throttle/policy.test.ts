// @vitest-environment node
import { describe, expect, it } from "vitest";
import { hostOf } from "../commands/throttle";
import type { TabBudgetRule } from "../settings/settings";
import { MAX_LEVEL, nextLevel, ruleFor, type Budget, type TabSample } from "./policy";

const GLOBAL: Budget = { cpuPercent: 25, memoryMb: 700 };
const sample = (host: string, extra: Partial<TabSample> = {}): TabSample => ({ host, cpuPercent: 5, memoryBytes: 100 * 1024 * 1024, audible: false, protectedTab: false, sharedProcess: false, ...extra });
const rule = (host: string, extra: Partial<TabBudgetRule> = {}): TabBudgetRule => ({ host, policy: "auto", cpuPercent: null, memoryMb: null, throttleWithAudio: false, ...extra });

describe("throttle policy", () => {
  it("a tab inside its budget is left alone; crossing either half throttles", () => {
    expect(nextLevel(0, sample("example.com"), GLOBAL, [])).toBe(0);
    expect(nextLevel(0, sample("example.com", { cpuPercent: 60 }), GLOBAL, [])).toBe(1);
    expect(nextLevel(0, sample("example.com", { memoryBytes: 900 * 1024 * 1024 }), GLOBAL, [])).toBe(1);
  });
  it("tightens and releases one step at a time, never past the top", () => {
    const hot = sample("example.com", { cpuPercent: 90 });
    expect(nextLevel(1, hot, GLOBAL, [])).toBe(2);
    expect(nextLevel(MAX_LEVEL, hot, GLOBAL, [])).toBe(MAX_LEVEL);
    expect(nextLevel(2, sample("example.com"), GLOBAL, [])).toBe(1);
    expect(nextLevel(1, sample("example.com"), GLOBAL, [])).toBe(0);
    expect(nextLevel(0, sample("example.com"), GLOBAL, [])).toBe(0);
  });
  it("an audible tab is never throttled unless its site says so", () => {
    const playing = sample("www.youtube.com", { cpuPercent: 80, audible: true });
    expect(nextLevel(2, playing, GLOBAL, [])).toBe(0);
    expect(nextLevel(0, sample("noisy.example", { cpuPercent: 80, audible: true }), GLOBAL, [rule("noisy.example", { throttleWithAudio: true })])).toBe(1);
  });
  it("an 'always' rule throttles a quiet tab, a 'never' rule outranks any measurement, a protected tab is left alone", () => {
    expect(nextLevel(0, sample("hog.example", { cpuPercent: null, memoryBytes: null }), GLOBAL, [rule("hog.example", { policy: "always" })])).toBe(1);
    expect(nextLevel(2, sample("docs.important.example", { cpuPercent: 99 }), GLOBAL, [rule("important.example", { policy: "never" })])).toBe(0);
    expect(nextLevel(0, sample("example.com", { cpuPercent: 99, protectedTab: true }), GLOBAL, [])).toBe(0);
  });
  it("a rule covers subdomains but not lookalikes, and the more specific rule wins", () => {
    const rules = [rule("youtube.com", { policy: "always" }), rule("music.youtube.com", { policy: "never" })];
    expect(ruleFor([rule("example.com")], "docs.example.com")).toBeDefined();
    expect(ruleFor([rule("example.com")], "notexample.com")).toBeUndefined();
    expect(ruleFor(rules, "music.youtube.com")?.policy).toBe("never");
    expect(ruleFor(rules, "www.youtube.com")?.policy).toBe("always");
  });
  it("a site budget replaces the global one in both directions", () => {
    const hot = sample("build.example", { cpuPercent: 40 });
    expect(nextLevel(0, hot, GLOBAL, [rule("build.example", { cpuPercent: 80 })])).toBe(0);
    expect(nextLevel(0, hot, GLOBAL, [rule("build.example", { cpuPercent: 10 })])).toBe(1);
  });
  it("shared memory is not held against a tab, shared CPU is; an unknown is not evidence of overuse", () => {
    expect(nextLevel(0, sample("example.com", { memoryBytes: 2 * 1024 ** 3, sharedProcess: true }), GLOBAL, [])).toBe(0);
    expect(nextLevel(0, sample("example.com", { memoryBytes: 2 * 1024 ** 3, sharedProcess: true, cpuPercent: 70 }), GLOBAL, [])).toBe(1);
    expect(nextLevel(0, sample("example.com", { cpuPercent: null, memoryBytes: null }), GLOBAL, [])).toBe(0);
  });
  it("a host comes from a web address only", () => {
    expect(hostOf("https://www.youtube.com/watch?v=1")).toBe("www.youtube.com");
    expect(hostOf("browser://newtab")).toBe("");
    expect(hostOf("not a url")).toBe("");
  });
});
