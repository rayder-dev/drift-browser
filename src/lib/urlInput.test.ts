import { describe, expect, it } from "vitest";
import { isProbablyUrl, resolveInput, resolveInputToUrl, withDotCom } from "./urlInput";
import { CustomEngine } from "./ipcApi";

const ENGINES: CustomEngine[] = [
  { keyword: "w", label: "Wikipedia", urlTemplate: "https://wiki.test/?q=%s" },
];

describe("isProbablyUrl and email addresses", () => {
  it("does not take an email address for a login to a site", () => {
    expect(isProbablyUrl("name@example.com")).toBe(false);
    expect(isProbablyUrl("name@example.com/path")).toBe(false);
  });

  it("still reads an @ in the path or after a scheme as part of an address", () => {
    expect(isProbablyUrl("example.com/@user")).toBe(true);
    expect(isProbablyUrl("https://user@example.com")).toBe(true);
  });
});

describe("isProbablyUrl and text that only looks like an address", () => {
  it("searches for what has no valid host", () => {
    for (const text of ["?foo.bar", '"hello.world"', "foo(bar).baz", "a..b", "-x.com", "т.е.", "e.g.", "https://", "https:///x.com", "example.com:99999"]) {
      expect(isProbablyUrl(text), text).toBe(false);
    }
  });

  it("still opens real addresses, including other scripts, ports and underscores", () => {
    for (const text of ["example.com", "пример.рф", "sub.example.co.uk/path?x=1", "example.com:8080", "my_host.example.com", "xn--e1afmkfd.xn--p1ai", "example.com."]) {
      expect(isProbablyUrl(text), text).toBe(true);
    }
  });
});

describe("resolveInputToUrl with keyword engines", () => {
  it("routes a keyword-prefixed line to that engine", () => {
    expect(resolveInputToUrl("w rust lang", "google", "", ENGINES)).toBe(
      "https://wiki.test/?q=rust%20lang",
    );
  });

  it("is case-insensitive about the keyword itself", () => {
    expect(resolveInputToUrl("W rust", "google", "", ENGINES)).toBe(
      "https://wiki.test/?q=rust",
    );
  });

  it("treats a keyword with nothing after it as an ordinary search", () => {
    expect(resolveInputToUrl("w", "google", "", ENGINES)).toContain("google.com");
  });

  it("leaves an unknown first word to the default engine", () => {
    expect(resolveInputToUrl("q rust", "google", "", ENGINES)).toContain("google.com");
  });

  it("still navigates to an address rather than searching", () => {
    expect(resolveInputToUrl("https://example.com/path", "google", "", ENGINES)).toBe(
      "https://example.com/path",
    );
    expect(resolveInputToUrl("example.com", "google", "", ENGINES)).toBe("https://example.com");
  });

  it("behaves exactly as before when no engines are defined", () => {
    expect(resolveInputToUrl("w rust", "google", "")).toContain("google.com");
  });
});

describe("isProbablyUrl on colons", () => {
  it("does not take a scheme-like word for a host", () => {
    expect(isProbablyUrl("javascript:document.cookie")).toBe(false);
    expect(isProbablyUrl("view-source:example.com")).toBe(false);
    expect(resolveInput("javascript:alert(document.domain)", "google", "").url).toMatch(/^https:\/\/www\.google\./);
  });
  it("keeps a port, and takes an IPv6 address in brackets as a local address", () => {
    expect(isProbablyUrl("example.com:8080/x")).toBe(true);
    expect(isProbablyUrl("[::1]:3000")).toBe(true);
    expect(resolveInput("[::1]:3000", "google", "")).toEqual({ url: "http://[::1]:3000", httpFallback: false });
  });
});

describe("isProbablyUrl on dotted numbers", () => {
  it("navigates to a real IPv4 address, with or without port and path", () => {
    expect(isProbablyUrl("192.168.1.10")).toBe(true);
    expect(isProbablyUrl("10.0.0.1:8080/status")).toBe(true);
    expect(isProbablyUrl("255.255.255.255")).toBe(true);
    expect(isProbablyUrl("0.0.0.0")).toBe(true);
  });

  it("searches for a dotted number that is not a valid address", () => {
    expect(isProbablyUrl("999.999.999.999")).toBe(false);
    expect(isProbablyUrl("256.1.1.1")).toBe(false);
    expect(isProbablyUrl("1.2.3.4.5")).toBe(false);
  });

  it("still searches for arithmetic and version numbers", () => {
    expect(isProbablyUrl("1.5")).toBe(false);
    expect(isProbablyUrl("3.14")).toBe(false);
  });
});

describe("resolveInput scheme choice", () => {
  it("guesses https for a scheme-less public host and allows falling back", () => {
    expect(resolveInput("example.com", "google", "")).toEqual({
      url: "https://example.com",
      httpFallback: true,
    });
  });

  it("keeps an explicit scheme and never falls back from it", () => {
    expect(resolveInput("https://example.com", "google", "")).toEqual({
      url: "https://example.com",
      httpFallback: false,
    });
    expect(resolveInput("http://example.com", "google", "")).toEqual({
      url: "http://example.com",
      httpFallback: false,
    });
  });

  it.each([
    "192.168.1.1",
    "10.0.0.138:8080/status",
    "localhost:3000",
    "localhost",
    "router.local",
    "nas.lan",
    "printer.home.arpa",
    "app.internal",
  ])("goes straight to http for local address %s", (input) => {
    expect(resolveInput(input, "google", "")).toEqual({
      url: `http://${input}`,
      httpFallback: false,
    });
  });

  it("does not fall back for a search", () => {
    expect(resolveInput("how to fix router", "google", "").httpFallback).toBe(false);
  });
});

describe("withDotCom", () => {
  it("wraps a bare word, as Ctrl+Enter does", () => {
    expect(withDotCom("drift")).toBe("www.drift.com");
    expect(withDotCom(" my-site ")).toBe("www.my-site.com");
    expect(withDotCom("яндекс")).toBe("www.яндекс.com");
  });

  it("leaves anything that is already more than a word", () => {
    expect(withDotCom("drift.app")).toBe("drift.app");
    expect(withDotCom("two words")).toBe("two words");
    expect(withDotCom("localhost:3000")).toBe("localhost:3000");
    expect(withDotCom("")).toBe("");
  });
});
