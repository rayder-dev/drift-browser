import { describe, expect, it } from "vitest";
import { Bookmark } from "./tauriApi";
import { groupBookmarksBySite, siteOf } from "./bookmarkGroups";

function bookmark(url: string, createdAt: number): Bookmark {
  return { id: `${url}-${createdAt}`, url, title: url, createdAt };
}

describe("siteOf", () => {
  it("groups a site's pages under one name regardless of path or query", () => {
    expect(siteOf("https://en.wikipedia.org/wiki/Rust")).toBe("en.wikipedia.org");
    expect(siteOf("https://en.wikipedia.org/wiki/Go?action=edit")).toBe("en.wikipedia.org");
  });

  it("treats www and bare host as the same site", () => {
    expect(siteOf("https://www.example.com/a")).toBe("example.com");
    expect(siteOf("https://example.com/b")).toBe("example.com");
  });

  /** Subdomains stay apart — see the doc comment for why this isn't
   * collapsed to a registrable domain. */
  it("keeps different subdomains apart", () => {
    expect(siteOf("https://docs.example.com/x")).toBe("docs.example.com");
    expect(siteOf("https://example.com/x")).toBe("example.com");
  });

  it("falls back to the raw string for an unparseable url", () => {
    expect(siteOf("not a url")).toBe("not a url");
  });
});

describe("groupBookmarksBySite", () => {
  it("buckets each site's bookmarks together", () => {
    const groups = groupBookmarksBySite([
      bookmark("https://a.test/1", 10),
      bookmark("https://b.test/1", 20),
      bookmark("https://a.test/2", 30),
    ]);
    expect(groups.map((g) => g.site)).toEqual(["a.test", "b.test"]);
    expect(groups[0].bookmarks.map((b) => b.url)).toEqual([
      "https://a.test/2",
      "https://a.test/1",
    ]);
  });

  /** The flat list was newest-first; ordering groups by their newest entry
   * keeps that feel — a site you just bookmarked into rises to the top. */
  it("orders groups by their newest bookmark, newest first within a group", () => {
    const groups = groupBookmarksBySite([
      bookmark("https://old.test/1", 1),
      bookmark("https://new.test/1", 100),
      bookmark("https://old.test/2", 2),
    ]);
    expect(groups.map((g) => g.site)).toEqual(["new.test", "old.test"]);
    expect(groups[1].bookmarks.map((b) => b.createdAt)).toEqual([2, 1]);
  });

  it("keeps a lone bookmark as its own single-entry group", () => {
    const groups = groupBookmarksBySite([bookmark("https://solo.test/1", 5)]);
    expect(groups).toHaveLength(1);
    expect(groups[0].bookmarks).toHaveLength(1);
  });

  it("loses no bookmarks", () => {
    const input = [
      bookmark("https://a.test/1", 1),
      bookmark("https://www.a.test/2", 2),
      bookmark("https://b.test/1", 3),
      bookmark("mailto:someone@example.com", 4),
    ];
    const total = groupBookmarksBySite(input).reduce((n, g) => n + g.bookmarks.length, 0);
    expect(total).toBe(input.length);
  });

  it("returns nothing for an empty list", () => {
    expect(groupBookmarksBySite([])).toEqual([]);
  });
});
