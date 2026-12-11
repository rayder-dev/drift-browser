// @vitest-environment node
import { describe, expect, it } from "vitest";
import { bookmarkletSource } from "../commands/bookmarklets";
import { checkAll, classify, isDisallowedHost } from "./linkCheck";

const fakeFetch = (answers: Record<string, number | "throw">, seen: string[] = []): typeof fetch =>
  (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    seen.push(`${init?.method ?? "GET"} ${url}`);
    const a = answers[url];
    if (a === "throw" || a === undefined) throw new TypeError("network");
    return new Response(null, { status: a });
  }) as typeof fetch;

describe("classify", () => {
  it("only 404 and 410 mean gone", () => {
    expect(classify(404)).toBe("gone");
    expect(classify(410)).toBe("gone");
  });
  it("a login wall or a server having a bad day is not a dead link", () => {
    for (const c of [401, 403, 429, 500, 503]) expect(classify(c), String(c)).toBe("unclear");
  });
  it("success and redirects are fine", () => {
    for (const c of [200, 204, 301, 302, 399]) expect(classify(c), String(c)).toBe("ok");
  });
});

describe("isDisallowedHost", () => {
  it("this computer and private networks are never requested", () => {
    for (const h of ["localhost", "foo.localhost", "LOCALHOST.", "127.0.0.1", "10.1.2.3", "192.168.0.1", "172.16.5.5", "172.31.255.255", "169.254.1.1", "100.64.0.1", "0.0.0.0", "[::1]", "::1", "::", "fc00::1", "fd12::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1"]) {
      expect(isDisallowedHost(h), h).toBe(true);
    }
  });
  it("an IPv4 address inside an IPv6 one is judged as the IPv4 address, in the hex form a URL gives it", () => {
    for (const h of ["[::ffff:7f00:1]", "[::ffff:a00:1]", "[::7f00:1]", "[64:ff9b::7f00:1]", "::ffff:c0a8:1"]) {
      expect(isDisallowedHost(h), h).toBe(true);
    }
    expect(isDisallowedHost("[::ffff:808:808]")).toBe(false);
    expect(isDisallowedHost("[2002:7f00:1::]")).toBe(true);
    expect(isDisallowedHost("[2002:808:808::]")).toBe(false);
    expect(isDisallowedHost(new URL("http://[::ffff:127.0.0.1]/").hostname)).toBe(true);
  });
  it("ordinary public hosts are allowed", () => {
    for (const h of ["example.com", "8.8.8.8", "172.32.0.1", "100.63.0.1", "2001:4860:4860::8888", "www.localhost.example.com"]) {
      expect(isDisallowedHost(h), h).toBe(false);
    }
  });
});

describe("checkAll", () => {
  it("reports the worst first and skips non-web and local bookmarks", async () => {
    const seen: string[] = [];
    const results = await checkAll(
      [
        ["1", "https://ok.test/", "Ok"],
        ["2", "https://gone.test/", "Gone"],
        ["3", "https://down.test/", "Down"],
        ["4", "https://login.test/", "Login"],
        ["5", "javascript:alert(1)", "Bookmarklet"],
        ["6", "http://localhost:8080/", "Local"],
        ["7", "http://192.168.1.1/", "Router"],
        ["8", "ftp://files.test/", "Ftp"],
      ],
      fakeFetch({ "https://ok.test/": 200, "https://gone.test/": 404, "https://down.test/": "throw", "https://login.test/": 403 }, seen),
    );
    expect(results.map((r) => [r.id, r.status])).toEqual([["2", "gone"], ["3", "unreachable"], ["4", "unclear"], ["1", "ok"]]);
    expect(seen.some((s) => s.includes("localhost") || s.includes("192.168"))).toBe(false);
    expect(results.find((r) => r.id === "2")?.httpStatus).toBe(404);
    expect(results.find((r) => r.id === "3")?.httpStatus).toBeNull();
  });
  it("asks again with GET when a server refuses HEAD", async () => {
    const seen: string[] = [];
    let n = 0;
    const f = (async (_u: string | URL | Request, init?: RequestInit) => {
      seen.push(init?.method ?? "GET");
      return new Response(null, { status: n++ === 0 ? 405 : 200 });
    }) as typeof fetch;
    const [r] = await checkAll([["1", "https://a.test/", "A"]], f);
    expect(seen).toEqual(["HEAD", "GET"]);
    expect(r.status).toBe("ok");
  });
  it("never has more than eight requests in flight", async () => {
    let inFlight = 0;
    let peak = 0;
    const f = (async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    await checkAll(Array.from({ length: 40 }, (_, i) => [String(i), `https://h${i}.test/`, "t"] as const), f);
    expect(peak).toBeLessThanOrEqual(8);
    expect(peak).toBeGreaterThan(1);
  });
  it("checks at most 2000 bookmarks", async () => {
    const seen: string[] = [];
    const f = fakeFetch(Object.fromEntries(Array.from({ length: 2100 }, (_, i) => [`https://h${i}.test/`, 200])), seen);
    const results = await checkAll(Array.from({ length: 2100 }, (_, i) => [String(i), `https://h${i}.test/`, "t"] as const), f);
    expect(results).toHaveLength(2000);
  });
});

describe("bookmarklet source", () => {
  it("is the percent-decoded script after javascript:", () => {
    expect(bookmarkletSource("javascript:alert(%22hi%22)")).toBe('alert("hi")');
    expect(bookmarkletSource("JavaScript:void(0)")).toBe("void(0)");
  });
  it("is null for anything else, and tolerates a bad escape", () => {
    expect(bookmarkletSource("https://a.test")).toBeNull();
    expect(bookmarkletSource("javascript:100%")).toBe("100%");
  });
});
