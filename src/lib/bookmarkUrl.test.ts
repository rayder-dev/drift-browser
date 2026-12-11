import { describe, expect, it } from "vitest";
import { canonicalBookmarkUrl, isSameBookmarkTarget } from "./bookmarkUrl";

describe("isSameBookmarkTarget", () => {
  it("ignores a playlist position that the site rewrites as you watch", () => {
    expect(
      isSameBookmarkTarget(
        "https://www.youtube.com/watch?v=fWNaR-rxAic&list=RDQNYT9wVwQ8A&index=8",
        "https://www.youtube.com/watch?v=fWNaR-rxAic&list=RDQNYT9wVwQ8A&index=9",
      ),
    ).toBe(true);
  });

  it("ignores campaign and click tracking added by the referrer", () => {
    expect(
      isSameBookmarkTarget(
        "https://example.com/post",
        "https://example.com/post?utm_source=twitter&fbclid=abc",
      ),
    ).toBe(true);
  });

  it("ignores a fragment", () => {
    expect(isSameBookmarkTarget("https://example.com/a", "https://example.com/a#section")).toBe(
      true,
    );
  });

  it("treats a bare host with and without a trailing slash as one page", () => {
    expect(isSameBookmarkTarget("https://example.com", "https://example.com/")).toBe(true);
  });

  it("keeps different videos apart", () => {
    expect(
      isSameBookmarkTarget(
        "https://www.youtube.com/watch?v=aaa&index=1",
        "https://www.youtube.com/watch?v=bbb&index=1",
      ),
    ).toBe(false);
  });

  it("keeps an unknown parameter significant", () => {
    expect(
      isSameBookmarkTarget("https://example.com/search?q=cats", "https://example.com/search?q=dogs"),
    ).toBe(false);
    expect(
      isSameBookmarkTarget("https://example.com/a?page=1", "https://example.com/a?page=2"),
    ).toBe(false);
  });

  it("keeps different hosts, schemes and paths apart", () => {
    expect(isSameBookmarkTarget("https://a.test/x", "https://b.test/x")).toBe(false);
    expect(isSameBookmarkTarget("http://a.test/x", "https://a.test/x")).toBe(false);
    expect(isSameBookmarkTarget("https://a.test/x", "https://a.test/y")).toBe(false);
  });

  it("keeps a queue position significant away from YouTube", () => {
    expect(isSameBookmarkTarget("https://shop.test/list?index=2", "https://shop.test/list?index=9")).toBe(false);
    expect(isSameBookmarkTarget("https://shop.test/p?feature=a", "https://shop.test/p?feature=b")).toBe(false);
    expect(isSameBookmarkTarget("https://www.youtube.com/watch?v=a&feature=share", "https://www.youtube.com/watch?v=a")).toBe(true);
    expect(isSameBookmarkTarget("https://www.youtube.com/watch?v=a&index=2", "https://www.youtube.com/watch?v=a&index=9")).toBe(true);
  });

  it("does not re-encode the query when only a tracker is taken out", () => {
    expect(canonicalBookmarkUrl("https://a.test/s?q=a%20b&utm_source=x")).toBe("https://a.test/s?q=a%20b");
    expect(isSameBookmarkTarget("https://a.test/s?q=a%20b&utm_source=x", "https://a.test/s?q=a%20b")).toBe(true);
  });

  it("falls back to a plain comparison for something that isn't a URL", () => {
    expect(canonicalBookmarkUrl("not a url")).toBe("not a url");
    expect(isSameBookmarkTarget("not a url", "not a url")).toBe(true);
  });
});
