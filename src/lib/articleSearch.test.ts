import { describe, expect, it } from "vitest";
import { articleText, blockText, searchArticles, snippetAround } from "./articleSearch";
import type { ReadingBlock, SavedArticle } from "./tauriApi";

function article(over: Partial<SavedArticle>): SavedArticle {
  return {
    id: "1",
    url: "https://example.com/a",
    title: "A title",
    siteName: "Example",
    blocks: [],
    note: "",
    savedAt: 0,
    ...over,
  };
}

const paragraph = (text: string): ReadingBlock => ({ type: "paragraph", text });

describe("blockText", () => {
  it("reads an image's alt, which describes the picture, and not its src", () => {
    // A CDN path matches on fragments of unrelated words; the alt is the
    // author's own description and is what someone is actually searching for.
    const image: ReadingBlock = {
      type: "image",
      src: "https://cdn.example.com/rust-hero-2019.png",
      alt: "An architecture diagram",
    };

    expect(blockText(image)).toBe("An architecture diagram");
  });

  it("reads the text of every other kind of block", () => {
    expect(blockText({ type: "heading", level: 2, text: "Chapter" })).toBe("Chapter");
    expect(blockText({ type: "listItem", text: "First" })).toBe("First");
    expect(blockText({ type: "quote", text: "Quoted" })).toBe("Quoted");
  });
});

describe("articleText", () => {
  it("separates blocks so a phrase cannot match across the seam between two", () => {
    const text = articleText([paragraph("ends here"), paragraph("starts there")]);

    expect(text.toLowerCase().includes("ends here starts there")).toBe(false);
  });
});

describe("snippetAround", () => {
  const long = "word ".repeat(60).trim();

  it("marks both ends when the match is buried in the middle", () => {
    const index = long.indexOf("word", 200);
    const snippet = snippetAround(long, index, 4);

    expect(snippet.startsWith("… ")).toBe(true);
    expect(snippet.endsWith(" …")).toBe(true);
  });

  it("does not pretend there is text before a match at the very start", () => {
    expect(snippetAround(long, 0, 4).startsWith("…")).toBe(false);
  });

  it("always contains the match itself", () => {
    const text = "the quick brown fox jumps over the lazy dog";
    const index = text.indexOf("fox");

    expect(snippetAround(text, index, 3)).toContain("fox");
  });

  it("collapses the line breaks between blocks into readable prose", () => {
    const text = articleText([paragraph("first line"), paragraph("second line")]);
    const index = text.indexOf("second");

    expect(snippetAround(text, index, 6)).not.toContain("\n");
  });
});

describe("searchArticles", () => {
  it("finds an article by a word that appears only in its body", () => {
    // The whole point: the text was already stored and was not being read.
    const found = article({
      id: "found",
      title: "Untitled note",
      blocks: [paragraph("A discussion of tombstones in distributed systems.")],
    });

    const results = searchArticles([found], "tombstones");

    expect(results).toHaveLength(1);
    expect(results[0].field).toBe("body");
  });

  it("shows context around a body match", () => {
    const results = searchArticles(
      [article({ blocks: [paragraph("the quick brown fox jumps over the lazy dog")] })],
      "fox",
    );

    expect(results[0].snippet).toContain("fox");
  });

  it("gives no snippet for a title match, where repeating it says nothing", () => {
    const results = searchArticles([article({ title: "Rust ownership" })], "ownership");

    expect(results[0].field).toBe("title");
    expect(results[0].snippet).toBeUndefined();
  });

  it("ranks a title match above an article that merely mentions the word", () => {
    const mentions = article({
      id: "mentions",
      title: "Something else",
      blocks: [paragraph("it mentions ownership in passing")],
    });
    const titled = article({ id: "titled", title: "Rust ownership" });

    const results = searchArticles([mentions, titled], "ownership");

    expect(results.map((r) => r.article.id)).toEqual(["titled", "mentions"]);
  });

  it("keeps the most-recently-saved order among equally relevant hits", () => {
    const first = article({ id: "first", title: "Rust ownership" });
    const second = article({ id: "second", title: "More ownership" });

    const results = searchArticles([first, second], "ownership");

    expect(results.map((r) => r.article.id)).toEqual(["first", "second"]);
  });

  it("matches case-insensitively", () => {
    const results = searchArticles([article({ blocks: [paragraph("Tombstones")] })], "TOMBSTONES");

    expect(results).toHaveLength(1);
  });

  it("returns everything untouched for an empty query", () => {
    // Re-sorting here would silently change the page's default view.
    const list = [article({ id: "a" }), article({ id: "b" })];

    expect(searchArticles(list, "   ").map((r) => r.article.id)).toEqual(["a", "b"]);
  });

  it("counts a match once, by its strongest field", () => {
    const both = article({ title: "ownership", blocks: [paragraph("ownership again")] });

    const results = searchArticles([both], "ownership");

    expect(results).toHaveLength(1);
    expect(results[0].field).toBe("title");
  });
});
