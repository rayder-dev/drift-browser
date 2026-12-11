// @vitest-environment node
import { describe, expect, it } from "vitest";
import { aggregate, cookieApplies, cookieToSet, normaliseHost, parentHost, rangeMs, toSiteCookie, visitedOrigins, type SiteCookie } from "./siteData";

const cookie = (over: Partial<SiteCookie>): SiteCookie => ({ name: "n", value: "v", domain: "a.test", path: "/", expires: null, secure: false, httpOnly: false, ...over });

describe("site data", () => {
  it("a leading dot and case do not make a different host", () => {
    expect(normaliseHost(".YouTube.com")).toBe("youtube.com");
    expect(normaliseHost("..a.test")).toBe("a.test");
  });
  it("a clear from the address bar reaches the parent domain's cookies only when asked", () => {
    expect(cookieApplies("youtube.com", "www.youtube.com", true)).toBe(true);
    expect(cookieApplies("www.youtube.com", "www.youtube.com", true)).toBe(true);
    expect(cookieApplies("youtube.com", "www.youtube.com", false)).toBe(false);
    expect(cookieApplies("notyoutube.com", "www.youtube.com", true)).toBe(false);
    expect(cookieApplies("com", "www.youtube.com", true)).toBe(false);
  });
  it("the parent of a host, until only two labels are left", () => {
    expect(parentHost("a.b.example.com")).toBe("b.example.com");
    expect(parentHost("www.example.com")).toBe("example.com");
    expect(parentHost("example.com")).toBeNull();
    expect(parentHost("localhost")).toBeNull();
  });
  it("cookies are grouped per host, the biggest first, counting what outlives the session", () => {
    const rows = aggregate([
      cookie({ domain: ".b.test", name: "x", value: "yyyyyyyy", expires: 100 }),
      cookie({ domain: "b.test", name: "z", value: "1" }),
      cookie({ domain: "a.test", name: "q" }),
    ]);
    expect(rows.map((r) => r.host)).toEqual(["b.test", "a.test"]);
    expect(rows[0]).toMatchObject({ cookies: 2, persistent: 1 });
    expect(rows[0].bytes).toBe("x".length + "yyyyyyyy".length + ".b.test".length + 1 + ("z".length + 1 + "b.test".length + 1));
  });
  it("ties in size are broken by host name", () => {
    const rows = aggregate([cookie({ domain: "b.test" }), cookie({ domain: "a.test" })]);
    expect(rows.map((r) => r.host)).toEqual(["a.test", "b.test"]);
  });
  it("a session cookie has no expiry and a persistent one keeps its time", () => {
    expect(toSiteCookie({ name: "a", value: "1", domain: "a.test", path: "/", secure: true, httpOnly: false, session: true, hostOnly: true, sameSite: "unspecified" }).expires).toBeNull();
    expect(toSiteCookie({ name: "a", value: "1", domain: "a.test", path: "/", secure: false, httpOnly: true, session: false, expirationDate: 1234, hostOnly: true, sameSite: "unspecified" })).toMatchObject({ expires: 1234, httpOnly: true });
  });
  it("ranges reach back the right distance and 'all' reaches back forever", () => {
    expect(rangeMs("hour")).toBe(3_600_000);
    expect(rangeMs("day")).toBe(86_400_000);
    expect(rangeMs("week")).toBe(604_800_000);
    expect(rangeMs("month")).toBe(2_592_000_000);
    expect(rangeMs("all")).toBeNull();
  });
  it("an edited host-only cookie stays host-only and keeps its SameSite rule", () => {
    const edit = { domain: "a.test", name: "sid", value: "2", path: "/", expires: null, secure: true, httpOnly: true };
    const set = cookieToSet(edit, { sameSite: "no_restriction" });
    expect(set.domain).toBeUndefined();
    expect(set).toMatchObject({ url: "https://a.test/", name: "sid", value: "2", sameSite: "no_restriction" });
    expect(cookieToSet({ ...edit, domain: ".a.test", secure: false }, undefined)).toMatchObject({ url: "http://a.test/", domain: ".a.test" });
    expect(cookieToSet(edit, { sameSite: "unspecified" }).sameSite).toBeUndefined();
    expect(cookieToSet({ ...edit, expires: 99 }, undefined).expirationDate).toBe(99);
  });
  it("visited origins are the http and https form of each web address, once", () => {
    expect(visitedOrigins(["https://a.test/x", "http://a.test:8080/y", "https://a.test/z", "browser://settings", "not a url"]).sort()).toEqual(
      ["http://a.test", "http://a.test:8080", "https://a.test", "https://a.test:8080"].sort(),
    );
  });
});
