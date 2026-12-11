// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flushAll } from "../storage/atomicFile";
import { hostMatchesList, isNavigable, isWebContent } from "../lib/urlPolicy";
import { HistoryStore } from "./storage";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "drift-hist-"));
});
afterEach(() => {
  flushAll();
  fs.rmSync(dir, { recursive: true, force: true });
});

const rows = () => JSON.parse(fs.readFileSync(path.join(dir, "history.json"), "utf8")) as unknown[];
const seed = (s: HistoryStore, n: number) =>
  s.replaceAll(Array.from({ length: n }, (_, i) => ({ url: `https://e.example/${i}`, title: "t", visitedAt: i })));

describe("HistoryStore", () => {
  it("has no length limit", () => {
    const s = new HistoryStore(dir);
    for (let i = 0; i < 6000; i++) s.record(`https://example.com/${i}`, "page");
    expect(s.recent(undefined, Number.MAX_SAFE_INTEGER)).toHaveLength(6000);
  });

  it("keeps only web pages", () => {
    const s = new HistoryStore(dir);
    s.record("browser://settings", "Settings");
    s.record("drift-app://app/settings.html", "Settings");
    s.record("https://real.example/", "Real");
    expect(s.recent(undefined, 10).map((e) => e.url)).toEqual(["https://real.example/"]);
  });

  it("a page of history starts where the last one ended", () => {
    const s = new HistoryStore(dir);
    seed(s, 10);
    const at = (offset: number, limit: number) => s.recentPage(undefined, offset, limit).map((e) => e.visitedAt);
    expect(at(0, 4)).toEqual([9, 8, 7, 6]);
    expect(at(4, 4)).toEqual([5, 4, 3, 2]);
    expect(at(8, 4)).toEqual([1, 0]);
    expect(at(10, 4)).toEqual([]);
    expect(s.recentPage("/7", 0, 5)).toHaveLength(1);
    expect(s.recentPage("/7", 1, 5)).toHaveLength(0);
  });

  it("removing history is on disk at once and a queued older write cannot bring it back", async () => {
    const s = new HistoryStore(dir);
    s.record("https://a.example/", "a");
    s.clear();
    expect(rows()).toHaveLength(0);
    await new Promise((r) => setTimeout(r, 1800));
    expect(rows()).toHaveLength(0);
  });

  it("removes one visit, one address, a time range and old entries", () => {
    const s = new HistoryStore(dir);
    s.replaceAll([
      { url: "https://a.example/", title: "a", visitedAt: 1 },
      { url: "https://a.example/", title: "a", visitedAt: 2 },
      { url: "https://b.example/", title: "b", visitedAt: 3 },
      { url: "https://c.example/", title: "c", visitedAt: 4 },
    ]);
    expect(s.removeVisit("https://a.example/", 1)).toBe(true);
    expect(s.removeVisit("https://a.example/", 99)).toBe(false);
    expect(s.removeUrl("https://a.example/")).toBe(1);
    expect(s.removeOlderThan(4)).toBe(1);
    s.clearSince(4);
    expect(s.recent(undefined, 10)).toEqual([]);
  });

  it("clearExceptHosts keeps the named sites and their subdomains only", () => {
    const s = new HistoryStore(dir);
    s.replaceAll([
      { url: "https://keep.example/", title: "", visitedAt: 1 },
      { url: "https://www.keep.example/x", title: "", visitedAt: 2 },
      { url: "https://sub.keep.example/", title: "", visitedAt: 3 },
      { url: "https://notkeep.example/", title: "", visitedAt: 4 },
    ]);
    s.clearExceptHosts(["keep.example"]);
    expect(s.recent(undefined, 10).map((e) => e.visitedAt).sort()).toEqual([1, 2, 3]);
  });

  it("the real title lands on the latest visit of that page", () => {
    const s = new HistoryStore(dir);
    s.replaceAll([
      { url: "https://a.example/", title: "old", visitedAt: 1 },
      { url: "https://a.example/", title: "", visitedAt: 2 },
    ]);
    s.updateLastTitle("https://a.example/", "New");
    expect(s.recent(undefined, 10).map((e) => e.title)).toEqual(["New", "old"]);
  });

  it("import skips a visit it already has", () => {
    const s = new HistoryStore(dir);
    const e = { url: "https://a.example/", title: "a", visitedAt: 5000 };
    expect(s.import([e, e, { ...e, visitedAt: 6000 }])).toBe(2);
    expect(s.import([e])).toBe(0);
  });

  it("import of an exported file adds nothing: the export keeps seconds, so a visit comes back a few hundred ms off", () => {
    const s = new HistoryStore(dir);
    s.replaceAll([{ url: "https://a.example/", title: "a", visitedAt: 5678 }]);
    expect(s.import([{ url: "https://a.example/", title: "a", visitedAt: 5000 }])).toBe(0);
  });

  it("top sites rank by visits, then recency", () => {
    const s = new HistoryStore(dir);
    s.replaceAll([
      { url: "https://a.example/", title: "A", visitedAt: 1 },
      { url: "https://b.example/", title: "B old", visitedAt: 2 },
      { url: "https://b.example/", title: "B", visitedAt: 5 },
      { url: "https://c.example/", title: "C", visitedAt: 9 },
    ]);
    expect(s.topSites(2).map((t) => [t.url, t.visitCount, t.label])).toEqual([
      ["https://b.example/", 2, "B"],
      ["https://c.example/", 1, "C"],
    ]);
  });

  it("truncates a very long title", () => {
    const s = new HistoryStore(dir);
    s.record("https://a.example/", "x".repeat(2000));
    expect(s.recent(undefined, 1)[0].title).toHaveLength(512);
  });

  it("survives a reload and sets aside a corrupt file", () => {
    const s = new HistoryStore(dir);
    s.record("https://a.example/", "a");
    flushAll();
    expect(new HistoryStore(dir).recent(undefined, 5)).toHaveLength(1);
    fs.writeFileSync(path.join(dir, "history.json"), "[{broken");
    expect(new HistoryStore(dir).recent(undefined, 5)).toEqual([]);
    expect(fs.readdirSync(dir).some((f) => f.startsWith("history.json.corrupt-"))).toBe(true);
  });
});

describe("urlPolicy", () => {
  it("web content is http(s) and not the browser's own page", () => {
    expect(isWebContent("https://example.com/")).toBe(true);
    expect(isWebContent("browser://history")).toBe(false);
    expect(isWebContent("javascript:alert(1)")).toBe(false);
    expect(isWebContent("not a url")).toBe(false);
  });
  it("a tab may go to web, about and browser pages only", () => {
    for (const ok of ["https://a.test", "http://a.test", "about:blank", "browser://settings"]) expect(isNavigable(ok)).toBe(true);
    for (const bad of ["file:///c:/x", "javascript:1", "data:text/html,x", "drift-app://app/index.html", "x"]) expect(isNavigable(bad)).toBe(false);
  });
  it("a host list matches on a label boundary", () => {
    expect(hostMatchesList(["example.com"], "www.example.com")).toBe(true);
    expect(hostMatchesList(["example.com"], "a.b.example.com")).toBe(true);
    expect(hostMatchesList(["example.com"], "notexample.com")).toBe(false);
    expect(hostMatchesList([], "example.com")).toBe(false);
  });
});
