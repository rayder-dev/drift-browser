// @vitest-environment node
import { describe, expect, it } from "vitest";
import vm from "node:vm";
import { autoplayBlocked, privacyScript, webgpuScript } from "./pageProtections";

function hasGpu(script: string, url: string): boolean {
  class Navigator {}
  Object.defineProperty(Navigator.prototype, "gpu", { get: () => ({}), configurable: true });
  const navigator = new Navigator();
  const u = new URL(url);
  const context = vm.createContext({ Navigator, navigator, location: { origin: u.origin, hostname: u.hostname } });
  vm.runInContext(script, context);
  return vm.runInContext("navigator.gpu !== undefined", context) as boolean;
}

describe("WebGPU per site", () => {
  it("is off unless the site was given it", () => {
    const s = webgpuScript(["https://webgpu.github.io"]);
    expect(hasGpu(s, "https://webgpu.github.io/webgpu-samples/")).toBe(true);
    expect(hasGpu(s, "https://www.youtube.com/watch?v=1")).toBe(false);
    expect(hasGpu(s, "https://www.twitch.tv/")).toBe(false);
    expect(hasGpu(webgpuScript([]), "https://webgpu.github.io/")).toBe(false);
  });
});

const off = { sendGpc: false, sendDnt: false, approximateLocation: false, warnInsecureForms: false };
const texts = { message: "m", dismiss: "d" };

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
