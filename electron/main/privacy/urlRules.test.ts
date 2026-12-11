// @vitest-environment node
import { describe, expect, it } from "vitest";
import { debrandClientHint, debrandUserAgent, isHumanCheckHost, originOfUrl, sameSiteHosts, siteUserAgent, stripTrackingParams } from "./urlRules";

describe("stripTrackingParams", () => {
  it("takes out utm_ and click-id parameters and keeps the rest exactly", () => {
    expect(stripTrackingParams("https://a.test/p?utm_source=x&id=7&fbclid=abc&q=a%20b")).toBe("https://a.test/p?id=7&q=a%20b");
  });
  it("drops the question mark when nothing is left", () => {
    expect(stripTrackingParams("https://a.test/p?utm_medium=m&gclid=1")).toBe("https://a.test/p");
  });
  it("is null when there is nothing to remove or it is not a web address", () => {
    expect(stripTrackingParams("https://a.test/p?id=7")).toBeNull();
    expect(stripTrackingParams("https://a.test/p")).toBeNull();
    expect(stripTrackingParams("browser://settings?utm_x=1")).toBeNull();
    expect(stripTrackingParams("not a url")).toBeNull();
  });
  it("matches names ignoring case and leaves the fragment", () => {
    expect(stripTrackingParams("https://a.test/?UTM_Source=x&keep=1#top")).toBe("https://a.test/?keep=1#top");
  });
});

describe("sites", () => {
  it("hosts of one registrable domain are one site", () => {
    expect(sameSiteHosts("www.imdb.com", "images.imdb.com")).toBe(true);
    expect(sameSiteHosts("a.co.uk", "b.co.uk")).toBe(false);
    expect(sameSiteHosts("alice.github.io", "bob.github.io")).toBe(false);
    expect(sameSiteHosts("a.vercel.app", "b.vercel.app")).toBe(false);
    expect(sameSiteHosts("www.alice.github.io", "api.alice.github.io")).toBe(true);
    expect(sameSiteHosts("www.imdb.com", "example.com")).toBe(false);
    expect(sameSiteHosts("localhost", "localhost")).toBe(true);
    expect(sameSiteHosts("127.0.0.1", "localhost")).toBe(false);
  });
  it("human-check hosts are recognised with their subdomains only", () => {
    expect(isHumanCheckHost("abc.eu-west-1.captcha.awswaf.com")).toBe(true);
    expect(isHumanCheckHost("hcaptcha.com")).toBe(true);
    expect(isHumanCheckHost("notawswaf.com")).toBe(false);
  });
  it("an origin is scheme, host and port", () => {
    expect(originOfUrl("https://a.test:8443/x?y")).toBe("https://a.test:8443");
    expect(originOfUrl("about:blank")).toBeNull();
  });
});

describe("user agent", () => {
  const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) drift/0.2.0 Chrome/152.0.0.0 Electron/44.7.0 Safari/537.36 Edg/152.0.0.0";
  it("drops the engine's app tokens and Edge and puts Drift last", () => {
    expect(debrandUserAgent(ua, "0.2.0", "drift")).toBe("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36 Drift/0.2.0");
  });
  it("is idempotent", () => {
    const once = debrandUserAgent(ua, "0.2.0", "drift");
    expect(debrandUserAgent(once, "0.2.0", "drift")).toBe(once);
  });
  it("a client-hint list loses Edge and gains Drift once", () => {
    const hint = '"Chromium";v="152", "Microsoft Edge";v="152", "Not?A_Brand";v="24"';
    const out = debrandClientHint(hint, "0");
    expect(out).toBe('"Chromium";v="152", "Not?A_Brand";v="24", "Drift";v="0"');
    expect(debrandClientHint(out, "0")).toBe(out);
  });
  it("a per-site user agent covers the host, www and subdomains, and nothing else", () => {
    const rules = { "example.com": "UA-1", "www.other.test": "UA-2" };
    expect(siteUserAgent(rules, "https://example.com/x")).toBe("UA-1");
    expect(siteUserAgent(rules, "https://www.example.com/")).toBe("UA-1");
    expect(siteUserAgent(rules, "https://a.b.example.com/")).toBe("UA-1");
    expect(siteUserAgent(rules, "https://other.test/")).toBe("UA-2");
    expect(siteUserAgent(rules, "https://notexample.com/")).toBeNull();
    expect(siteUserAgent({}, "https://example.com/")).toBeNull();
  });
});
