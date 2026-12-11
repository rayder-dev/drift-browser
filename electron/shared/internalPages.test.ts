import { describe, expect, it } from "vitest";
import { internalAddressOf, resolveInternalPage } from "./internalPages";

describe("the browser's own pages", () => {
  it("know a page by its address with or without a place inside it", () => {
    expect(internalAddressOf("drift-app://app/settings.html")).toBe("browser://settings");
    expect(internalAddressOf("drift-app://app/settings.html#search")).toBe("browser://settings");
    expect(internalAddressOf("drift-app://app/history.html?q=a")).toBe("browser://history");
    expect(internalAddressOf("drift-app://app/plugin-page.html?id=stashes#x")).toBe("browser://plugin/stashes");
  });

  it("do not take other addresses for their own", () => {
    expect(internalAddressOf("drift-app://app/unknown.html#a")).toBeNull();
    expect(internalAddressOf("https://example.com/settings.html")).toBeNull();
    expect(internalAddressOf("drift-app://other/settings.html")).toBeNull();
  });

  it("tell the New Tab page of a private tab that it is one, and no other page", () => {
    expect(resolveInternalPage("browser://newtab", true)).toBe("drift-app://app/newtab.html?incognito=1");
    expect(resolveInternalPage("browser://newtab#a", true)).toBe("drift-app://app/newtab.html?incognito=1#a");
    expect(resolveInternalPage("browser://newtab?x=1", true)).toBe("drift-app://app/newtab.html?x=1&incognito=1");
    expect(resolveInternalPage("browser://newtab", false)).toBe("drift-app://app/newtab.html");
    expect(resolveInternalPage("browser://settings", true)).toBe("drift-app://app/settings.html");
    expect(internalAddressOf("drift-app://app/newtab.html?incognito=1")).toBe("browser://newtab");
  });

  it("open a page at a place inside it", () => {
    expect(resolveInternalPage("browser://settings")).toBe("drift-app://app/settings.html");
    expect(resolveInternalPage("browser://settings#search")).toBe("drift-app://app/settings.html#search");
    expect(resolveInternalPage("browser://nothing#a")).toBeNull();
    expect(resolveInternalPage("https://example.com/")).toBeNull();
  });
});
