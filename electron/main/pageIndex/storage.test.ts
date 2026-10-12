// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { clampBlocks, SavedArticlesStore } from "../reading/articles";
import { sanitizeFeeds } from "../commands/reading";
import { findCaseInsensitive, MAX_PAGES, MAX_TEXT_CHARS, PageIndexStore, snippetAround } from "./storage";

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "drift-index-"));

describe("page text index", () => {
  it("finds a page by a phrase from its body, ignoring case", () => {
    const i = new PageIndexStore(dir());
    i.record("https://a.test/", "Title", "A long discussion of Tombstones in distributed systems.");
    const hits = i.search("TOMBSTONES", 10);
    expect(hits).toHaveLength(1);
    expect(hits[0].snippet).toContain("Tombstones");
  });
  it("revisiting replaces the text, the newest page comes first", () => {
    const i = new PageIndexStore(dir());
    i.record("https://a.test/", "", "the original wording");
    i.record("https://a.test/", "", "the revised wording");
    i.record("https://b.test/", "", "the shared revised word");
    expect(i.size).toBe(2);
    expect(i.search("original", 10)).toEqual([]);
    expect(i.search("revised", 10).map((h) => h.url)).toEqual(["https://b.test/", "https://a.test/"]);
  });
  it("is bounded in pages and in text per page", () => {
    const i = new PageIndexStore(dir());
    for (let n = 0; n < MAX_PAGES + 5; n++) i.record(`https://x.test/${n}`, "", `page ${n}`);
    expect(i.size).toBe(MAX_PAGES);
    i.record("https://big.test/", "", "x".repeat(MAX_TEXT_CHARS * 3));
    expect(i.search("x", 1)[0].snippet.length).toBeLessThan(400);
  });
  it("a letter that grows when lowercased does not shift the match", () => {
    const m = findCaseInsensitive("İİİ then the needle word", "NEEDLE")!;
    expect(Array.from("İİİ then the needle word").slice(m.start, m.start + m.length).join("")).toBe("needle");
    expect(findCaseInsensitive("abc", "")).toBeNull();
  });
  it("snippets mark only the side that was cut", () => {
    const long = "word ".repeat(100);
    const s = snippetAround(long, 0, 4);
    expect(s.startsWith("…")).toBe(false);
    expect(s.endsWith("…")).toBe(true);
  });
  it("clearing and removing leave nothing behind, on disk too", () => {
    const d = dir();
    const i = new PageIndexStore(d);
    i.record("https://a.test/", "", "secret words");
    i.record("https://b.test/", "", "kept words");
    i.removeUrl("https://a.test/");
    expect(new PageIndexStore(d).search("secret", 5)).toEqual([]);
    expect(new PageIndexStore(d).search("kept", 5)).toHaveLength(1);
    i.clear();
    expect(new PageIndexStore(d).size).toBe(0);
  });
  it("keeps only what is left of history", () => {
    const i = new PageIndexStore(dir());
    i.record("https://a.test/", "", "one");
    i.record("https://b.test/", "", "two");
    i.retainUrls(new Set(["https://b.test/"]));
    expect(i.size).toBe(1);
  });
  it("non-Latin text is found", () => {
    const i = new PageIndexStore(dir());
    i.record("https://a.test/", "", "Синхронизация между устройствами – это сложно");
    expect(i.search("устройствами", 5)[0].snippet).toContain("устройствами");
  });
});

describe("saved articles", () => {
  it("saving an address again keeps the id and the note", () => {
    const s = new SavedArticlesStore(dir());
    const first = s.add("https://a.test/", "T", "a.test", [{ type: "paragraph", text: "x" }]);
    s.updateNote(first.id, "my note");
    const again = s.add("https://a.test/", "T2", "a.test", [{ type: "paragraph", text: "y" }]);
    expect(again.id).toBe(first.id);
    expect(again.note).toBe("my note");
    expect(s.list()).toHaveLength(1);
    expect(s.isSaved("https://a.test/")).toBe(true);
    s.remove(first.id);
    expect(s.isSaved("https://a.test/")).toBe(false);
  });
  it("survives a restart", () => {
    const d = dir();
    new SavedArticlesStore(d).add("https://a.test/", "T", "a", []);
    expect(new SavedArticlesStore(d).list()[0].title).toBe("T");
  });
  it("blocks from a page are bounded and malformed ones dropped", () => {
    const blocks = clampBlocks([{ type: "paragraph", text: "ok" }, { type: "script", text: "x" }, null, { type: "heading", level: 99, text: "h" }, { type: "image", src: "https://i/x.png", alt: "a" }]);
    expect(blocks).toEqual([{ type: "paragraph", text: "ok" }, { type: "heading", level: 2, text: "h" }, { type: "image", src: "https://i/x.png", alt: "a" }]);
    expect(clampBlocks("nope")).toEqual([]);
    expect(clampBlocks(Array.from({ length: 5000 }, () => ({ type: "paragraph", text: "p" }))).length).toBe(2000);
    expect(clampBlocks([{ type: "paragraph", text: "x".repeat(500_000) }])[0]).toMatchObject({ type: "paragraph" });
  });
});

describe("feeds", () => {
  it("keeps web addresses once, at most ten, with short titles", () => {
    const many = Array.from({ length: 30 }, (_, n) => ({ url: `https://f.test/${n}`, title: "t" }));
    expect(sanitizeFeeds(many)).toHaveLength(10);
    const out = sanitizeFeeds([{ url: "javascript:alert(1)", title: "x" }, { url: "https://f.test/a", title: "y".repeat(500) }, { url: "https://f.test/a", title: "dup" }]);
    expect(out).toHaveLength(1);
    expect(out[0].title.length).toBe(200);
    expect(sanitizeFeeds("nope")).toEqual([]);
  });
});
