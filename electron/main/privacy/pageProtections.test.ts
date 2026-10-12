// @vitest-environment node
import { describe, expect, it } from "vitest";
import { autoplayBlocked, darkWantedForUrl, privacyScript } from "./pageProtections";

const off = { sendGpc: false, sendDnt: false, approximateLocation: false, warnInsecureForms: false };
const texts = { message: "m", dismiss: "d" };

describe("dark mode", () => {
  it("is for websites only", () => {
    expect(darkWantedForUrl(true, "https://example.com/")).toBe(true);
    expect(darkWantedForUrl(false, "https://example.com/")).toBe(false);
    expect(darkWantedForUrl(true, "drift-app://app/newtab.html")).toBe(false);
    expect(darkWantedForUrl(true, "about:blank")).toBe(false);
  });
});

describe("autoplay policy", () => {
  it("a site's Allow beats the global block, its Deny beats the global allow", () => {
    expect(autoplayBlocked(true, false, "allow")).toBe(false);
    expect(autoplayBlocked(false, false, "deny")).toBe(true);
    expect(autoplayBlocked(true, false, "ask")).toBe(true);
    expect(autoplayBlocked(false, false, "ask")).toBe(false);
  });
  it("a private tab only follows the global setting", () => {
    expect(autoplayBlocked(true, true, "allow")).toBe(true);
    expect(autoplayBlocked(false, true, "deny")).toBe(false);
  });
});

describe("privacy script", () => {
  it("is empty when nothing is asked for", () => {
    expect(privacyScript(off, texts)).toBe("");
  });
  it("carries the signals that are on", () => {
    const s = privacyScript({ ...off, sendGpc: true }, texts);
    expect(s).toContain("if (true) define(Navigator.prototype, 'globalPrivacyControl'");
    expect(s).toContain("if (false) define(Navigator.prototype, 'doNotTrack'");
  });
  it("the warning words cannot break out of the script", () => {
    const s = privacyScript({ ...off, warnInsecureForms: true }, { message: '"; alert(1); "', dismiss: "x" });
    expect(s).toContain('\\"; alert(1); \\"');
  });
  it("is valid JavaScript", () => {
    expect(() => new Function(privacyScript({ sendGpc: true, sendDnt: true, approximateLocation: true, warnInsecureForms: true }, texts))).not.toThrow();
  });
});
