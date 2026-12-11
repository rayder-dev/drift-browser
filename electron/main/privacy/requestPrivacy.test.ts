import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { getVersion: () => "0.2.0", getName: () => "Drift" } }));

const { siteUserAgentScript } = await import("./requestPrivacy");

function onPage(script: string, host: string): { userAgent: string; appVersion: string } {
  class Navigator {
    get userAgent(): string {
      return "Mozilla/5.0 Drift/0.2.0";
    }
    get appVersion(): string {
      return "5.0 Drift/0.2.0";
    }
  }
  const navigator = new Navigator();
  const context = vm.createContext({ Navigator, navigator, location: { hostname: host } });
  vm.runInContext(script, context);
  return { userAgent: navigator.userAgent, appVersion: navigator.appVersion };
}

describe("siteUserAgentScript", () => {
  it("is nothing without rules", () => {
    expect(siteUserAgentScript({})).toBeNull();
  });

  it("gives the page's scripts the user agent its site asked for, subdomains included", () => {
    const script = siteUserAgentScript({ "www.example.com": "Mozilla/5.0 Other/1.0" }) as string;
    expect(onPage(script, "m.example.com")).toEqual({ userAgent: "Mozilla/5.0 Other/1.0", appVersion: "5.0 Other/1.0" });
    expect(onPage(script, "example.com").userAgent).toBe("Mozilla/5.0 Other/1.0");
  });

  it("leaves other sites alone, including one whose name only ends the same", () => {
    const script = siteUserAgentScript({ "example.com": "Mozilla/5.0 Other/1.0" }) as string;
    expect(onPage(script, "notexample.com").userAgent).toBe("Mozilla/5.0 Drift/0.2.0");
  });
});
