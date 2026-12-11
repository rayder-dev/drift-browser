// @vitest-environment node
import { describe, expect, it } from "vitest";
import { decodeBody, looksLikeAddress, parseSuggestions, suggestUrl } from "./suggestions";

describe("decodeBody", () => {
  it("reads a reply in the character set it names, not always as UTF-8", () => {
    const cp1251 = new Uint8Array([0xef, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]);
    expect(decodeBody(cp1251, "text/javascript; charset=windows-1251")).toBe("привет");
    expect(decodeBody(new TextEncoder().encode("привет"), "application/json")).toBe("привет");
    expect(decodeBody(new TextEncoder().encode("ok"), "text/plain; charset=not-a-charset")).toBe("ok");
  });
});

describe("suggestions", () => {
  it("each engine is asked for its own suggestions, with the query encoded", () => {
    expect(suggestUrl("google", "rust")).toContain("google.com");
    expect(suggestUrl("duckduckgo", "rust")).toContain("duckduckgo.com");
    expect(suggestUrl("bing", "rust")).toContain("bing.com");
    expect(suggestUrl("yandex", "rust")).toContain("yandex.ru");
    expect(suggestUrl("google", "a b&c=d")).toMatch(/q=a%20b%26c%3Dd$/);
  });
  it("a custom engine makes no remote lookup", () => {
    expect(suggestUrl("custom", "rust")).toBeNull();
    expect(suggestUrl("", "rust")).toBeNull();
    expect(suggestUrl("my-keyword", "rust")).toBeNull();
  });
  it("an address is not sent to the search engine but words are", () => {
    for (const a of ["https://bank.example/account?id=7", "example.com/path", "http://a.test"]) expect(looksLikeAddress(a), a).toBe(true);
    for (const w of ["rust", "rust book", "what is 1/2 of 10", "", "   "]) expect(looksLikeAddress(w), w).toBe(false);
  });
  it("reads the OpenSearch array shape", () => {
    expect(parseSuggestions(["ru", ["rust", "rust book", "rustup"]])).toEqual(["rust", "rust book", "rustup"]);
  });
  it("reads the object list shape", () => {
    expect(parseSuggestions([{ phrase: "rust" }, { suggestion: "rust book" }, { other: 1 }])).toEqual(["rust", "rust book"]);
  });
  it("takes at most five and ignores junk", () => {
    expect(parseSuggestions(["q", ["1", "2", "3", "4", "5", "6", "7"]])).toHaveLength(5);
    expect(parseSuggestions(["q", ["ok", 5, null]])).toEqual(["ok"]);
    expect(parseSuggestions(null)).toEqual([]);
    expect(parseSuggestions({ not: "a list" })).toEqual([]);
  });
});
