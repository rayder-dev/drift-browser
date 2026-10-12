import { describe, expect, it } from "vitest";
import { avatarColor, domainOf, faviconUrl, splitAddress } from "./url";

describe("domainOf", () => {
  it("strips the scheme and a leading www.", () => {
    expect(domainOf("https://www.example.com/a/b?c=1")).toBe("example.com");
    expect(domainOf("http://example.com")).toBe("example.com");
  });

  it("keeps subdomains that are not www", () => {
    expect(domainOf("https://docs.example.com/x")).toBe("docs.example.com");
  });

  it("returns the input unchanged when it is not a URL", () => {
    expect(domainOf("not a url")).toBe("not a url");
  });
});

describe("splitAddress", () => {
  it("separates the domain from the path", () => {
    expect(splitAddress("https://www.example.com/a/b")).toEqual({
      domain: "example.com",
      path: "/a/b",
    });
  });

  it("treats a bare root path as empty rather than a lone slash", () => {
    expect(splitAddress("https://example.com/")).toEqual({ domain: "example.com", path: "" });
  });

  it("keeps the query string and fragment on the path side", () => {
    expect(splitAddress("https://example.com/s?q=1#top")).toEqual({
      domain: "example.com",
      path: "/s?q=1#top",
    });
  });

  it("falls back to the whole string while a query is being typed", () => {
    expect(splitAddress("how to ")).toEqual({ domain: "how to ", path: "" });
  });

  // The port is part of the origin: hiding it made a page on an
  // attacker-chosen port look identical to the real site on 443.
  it("keeps a non-default port visible", () => {
    expect(splitAddress("https://example.com:8443/login")).toEqual({
      domain: "example.com:8443",
      path: "/login",
    });
    expect(splitAddress("http://localhost:1420/x")).toEqual({
      domain: "localhost:1420",
      path: "/x",
    });
  });

  // Internal pages are shown by their `browser://` sentinel; splitting one
  // on its "host" left the address bar reading a lone "settings".
  it("keeps a non-http(s) address whole", () => {
    expect(splitAddress("browser://settings")).toEqual({
      domain: "browser://settings",
      path: "",
    });
    expect(splitAddress("file:///C:/notes.txt")).toEqual({
      domain: "file:///C:/notes.txt",
      path: "",
    });
  });

  it("omits the scheme's default port", () => {
    expect(splitAddress("https://example.com:443/a")).toEqual({
      domain: "example.com",
      path: "/a",
    });
  });
});

describe("faviconUrl", () => {
  it("builds an origin-relative favicon path for http(s)", () => {
    expect(faviconUrl("https://example.com/deep/page")).toBe("https://example.com/favicon.ico");
  });

  it("refuses non-http(s) schemes so no favicon is fetched for them", () => {
    expect(faviconUrl("file:///C:/secret.txt")).toBeNull();
    expect(faviconUrl("javascript:alert(1)")).toBeNull();
    expect(faviconUrl("browser://newtab")).toBeNull();
  });

  it("returns null for unparseable input", () => {
    expect(faviconUrl("")).toBeNull();
  });
});

describe("avatarColor", () => {
  it("is deterministic for the same input", () => {
    expect(avatarColor("Work")).toBe(avatarColor("Work"));
  });

  it("always returns a colour from the palette", () => {
    for (const name of ["", "a", "Personal", "üñïçø∂é", "x".repeat(500)]) {
      expect(avatarColor(name)).toMatch(/^#[0-9a-f]{6}$/);
    }
  });
});
