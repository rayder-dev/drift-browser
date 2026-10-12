import { describe, expect, it } from "vitest";
import { fuzzyFilter, fuzzyScore } from "./fuzzy";

const tabs = [
  { title: "Inna - Hot (Official Video HD) - YouTube", url: "https://www.youtube.com/watch?v=Vh_3zdmaHbk" },
  { title: "Законопослушный гражданин (2009) смотреть онлайн", url: "https://kinogo.online/filmy/7754.html" },
  { title: "rust-lang/rust: Empowering everyone", url: "https://github.com/rust-lang/rust" },
  { title: "New tab", url: "browser://newtab" },
];
const find = (q: string) => fuzzyFilter(tabs, q, (t) => t).map((t) => t.title.slice(0, 12));

describe("fuzzyScore", () => {
  it("matches everything on an empty query", () => {
    expect(fuzzyScore("  ", "a", "b")).toBe(0);
  });

  it("needs every word, in any order", () => {
    expect(fuzzyScore("video inna", "Inna - Hot (Official Video HD)", "")).not.toBeNull();
    expect(fuzzyScore("video zzz", "Inna - Hot (Official Video HD)", "")).toBeNull();
  });

  it("finds a word in the address when the title lacks it", () => {
    expect(fuzzyScore("kinogo", "Законопослушный гражданин", "https://kinogo.online/x")).not.toBeNull();
  });

  it("ignores the scheme and www so they never match", () => {
    expect(fuzzyScore("https", "Page", "https://example.com/")).toBeNull();
    expect(fuzzyScore("www", "Page", "https://www.example.com/")).toBeNull();
  });

  it("tolerates skipped letters", () => {
    expect(fuzzyScore("ytb", "YouTube", "")).not.toBeNull();
    expect(fuzzyScore("ytz", "YouTube", "")).toBeNull();
  });

  it("ranks a substring above a scattered match", () => {
    const substring = fuzzyScore("tube", "YouTube", "")!;
    const scattered = fuzzyScore("ytb", "YouTube", "")!;
    expect(substring).toBeGreaterThan(scattered);
  });

  it("prefers the start of a word", () => {
    const start = fuzzyScore("hot", "Inna - Hot", "")!;
    const middle = fuzzyScore("hot", "Photo", "")!;
    expect(start).toBeGreaterThan(middle);
  });
});

describe("fuzzyFilter", () => {
  it("keeps the strip's order on an empty query", () => {
    expect(find("")).toHaveLength(4);
    expect(find("")[0]).toBe("Inna - Hot (");
  });

  it("drops tabs that do not match", () => {
    expect(find("github")).toEqual(["rust-lang/ru"]);
  });

  it("matches Cyrillic", () => {
    expect(find("гражд")).toEqual(["Законопослуш"]);
  });

  it("puts the better title match first", () => {
    expect(find("rust")[0]).toBe("rust-lang/ru");
  });
});
