// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { collect, readBookmarks, readHistory, type ImportedBookmark } from "./chromiumImport";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "drift-import-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const tree = {
  roots: {
    bookmark_bar: {
      type: "folder",
      name: "Bookmarks bar",
      children: [
        { type: "url", name: "Rust", url: "https://rust-lang.org/" },
        { type: "folder", name: "Nested", children: [{ type: "url", name: "Docs", url: "https://doc.rust-lang.org/" }] },
      ],
    },
    other: {
      type: "folder",
      name: "Other",
      children: [
        { type: "url", name: "Bookmarklet", url: "javascript:alert(1)" },
        { type: "url", name: "Internal", url: "chrome://settings" },
      ],
    },
  },
};

describe("importing from another browser", () => {
  it("flattens every folder including nested ones, keeps bookmarklets, skips the source's own pages", () => {
    const out: ImportedBookmark[] = [];
    for (const root of Object.values(tree.roots)) collect(root, out);
    const urls = out.map((b) => b.url);
    expect(urls).toContain("https://rust-lang.org/");
    expect(urls).toContain("https://doc.rust-lang.org/");
    expect(urls).toContain("javascript:alert(1)");
    expect(urls.some((u) => u.startsWith("chrome://"))).toBe(false);
  });
  it("reads a profile folder, once per address across profiles", () => {
    fs.mkdirSync(path.join(dir, "Default"));
    fs.mkdirSync(path.join(dir, "Profile 1"));
    fs.writeFileSync(path.join(dir, "Default", "Bookmarks"), JSON.stringify(tree));
    fs.writeFileSync(path.join(dir, "Profile 1", "Bookmarks"), JSON.stringify(tree));
    expect(readBookmarks("chrome", dir).map((b) => b.url).sort()).toEqual(["https://doc.rust-lang.org/", "https://rust-lang.org/", "javascript:alert(1)"]);
  });
  it("a broken Bookmarks file gives nothing instead of an error", () => {
    fs.writeFileSync(path.join(dir, "Bookmarks"), "{not json");
    expect(readBookmarks("chrome", dir)).toEqual([]);
    expect(readBookmarks("chrome", path.join(dir, "nowhere"))).toEqual([]);
  });
  it("reads history from a copy of the SQLite file, converting Chrome's 1601-based microseconds", () => {
    fs.mkdirSync(path.join(dir, "Default"));
    const db = new DatabaseSync(path.join(dir, "Default", "History"));
    db.exec("CREATE TABLE urls (id INTEGER PRIMARY KEY, url TEXT, title TEXT); CREATE TABLE visits (id INTEGER PRIMARY KEY, url INTEGER, visit_time INTEGER);");
    const unixMs = Date.UTC(2024, 0, 2, 3, 4, 5);
    const webkitMicros = BigInt(unixMs + 11_644_473_600_000) * 1000n;
    db.prepare("INSERT INTO urls VALUES (1, 'https://a.test/', 'A page'), (2, 'chrome://settings', 'Settings'), (3, 'http://b.test/', NULL)").run();
    db.prepare("INSERT INTO visits (url, visit_time) VALUES (1, ?), (2, ?), (3, ?)").run(webkitMicros, webkitMicros, webkitMicros - 1000n);
    db.close();
    const visits = readHistory("chrome", dir);
    expect(visits.map((v) => v.url).sort()).toEqual(["http://b.test/", "https://a.test/"]);
    expect(visits.find((v) => v.url === "https://a.test/")).toMatchObject({ title: "A page", visitedAt: unixMs });
    expect(visits.find((v) => v.url === "http://b.test/")?.title).toBe("");
    expect(fs.readdirSync(os.tmpdir()).some((f) => f.startsWith(`drift-history-import-${process.pid}`))).toBe(false);
  });
  it("also reads visits that are still only in the write-ahead log of a running browser", () => {
    fs.mkdirSync(path.join(dir, "Default"));
    const db = new DatabaseSync(path.join(dir, "Default", "History"));
    db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE urls (id INTEGER PRIMARY KEY, url TEXT, title TEXT); CREATE TABLE visits (id INTEGER PRIMARY KEY, url INTEGER, visit_time INTEGER);");
    const webkitMicros = BigInt(Date.UTC(2024, 0, 2) + 11_644_473_600_000) * 1000n;
    db.prepare("INSERT INTO urls VALUES (1, 'https://fresh.test/', 'Fresh')").run();
    db.prepare("INSERT INTO visits (url, visit_time) VALUES (1, ?)").run(webkitMicros);
    try {
      expect(readHistory("chrome", dir).map((v) => v.url)).toEqual(["https://fresh.test/"]);
      expect(fs.readdirSync(os.tmpdir()).some((f) => f.startsWith(`drift-history-import-${process.pid}`))).toBe(false);
    } finally {
      db.close();
    }
  });
});
