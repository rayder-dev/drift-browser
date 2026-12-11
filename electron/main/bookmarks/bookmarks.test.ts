// @vitest-environment node
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FoldersStore } from "./folders";
import { HiddenLock } from "./lock";
import { BookmarksStore, canonicalUrl } from "./storage";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "drift-bm-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("canonicalUrl", () => {
  it("a playlist position does not make a new bookmark", () => {
    expect(canonicalUrl("https://www.youtube.com/watch?v=fWNaR-rxAic&list=RD1&index=8")).toBe(
      canonicalUrl("https://www.youtube.com/watch?v=fWNaR-rxAic&list=RD1&index=9"),
    );
  });
  it("ignores fragment, tracking parameters and a bare trailing slash", () => {
    expect(canonicalUrl("https://example.com/#top")).toBe("https://example.com");
    expect(canonicalUrl("https://example.com/a?utm_source=x&id=7")).toBe("https://example.com/a?id=7");
    expect(canonicalUrl("https://example.com/a/")).toBe("https://example.com/a/");
  });
  it("keeps the parameters that matter", () => {
    expect(canonicalUrl("https://x.test/p?q=1")).not.toBe(canonicalUrl("https://x.test/p?q=2"));
  });
  it("compares something that is not a URL as typed", () => {
    expect(canonicalUrl("  not a url ")).toBe("not a url");
  });
});

describe("BookmarksStore", () => {
  it("does not add the same page twice, and persists", () => {
    const s = new BookmarksStore(dir);
    s.add("https://a.test/?utm_source=x", "A");
    s.add("https://a.test/", "A again");
    expect(s.list()).toHaveLength(1);
    expect(new BookmarksStore(dir).list()[0].title).toBe("A");
  });
  it("hides, renames, files and removes by address", () => {
    const s = new BookmarksStore(dir);
    s.add("https://a.test/", "A");
    s.add("https://b.test/", "B");
    s.setHidden(["https://a.test/#x"], true);
    s.renameByUrl("https://b.test/", "  Bee  ");
    s.setFolder(["https://b.test/"], "f1");
    const list = s.list();
    expect(list.find((b) => b.url === "https://a.test/")?.hidden).toBe(true);
    expect(list.find((b) => b.url === "https://b.test/")).toMatchObject({ title: "Bee", folderId: "f1" });
    s.clearFolder("f1");
    expect(s.list().find((b) => b.url === "https://b.test/")?.folderId).toBeNull();
    s.removeByUrls(["https://a.test/", "https://b.test/"]);
    expect(s.list()).toEqual([]);
  });
  it("hiding by record leaves a copy of the same address in another folder as it was", () => {
    const s = new BookmarksStore(dir);
    s.add("https://same.example/", "Ordinary");
    s.setHidden(["https://same.example/"], true);
    s.add("https://same.example/", "Copy", false);
    const [hidden, ordinary] = [s.list().find((b) => b.hidden)!, s.list().find((b) => !b.hidden)!];
    s.setFolder(["https://same.example/"], "public", false);
    s.setHiddenIf((b) => b.id === hidden.id, false);
    s.setHiddenIf((b) => b.folderId === "private", true);
    expect(s.list().find((b) => b.id === ordinary.id)?.hidden).toBe(false);
    s.setHiddenIf((b) => b.id === ordinary.id, true);
    expect(s.list().find((b) => b.id === hidden.id)?.hidden).toBe(false);
  });
  it("with the lock shut, a hidden bookmark of the address neither blocks an ordinary one nor goes with it", () => {
    const s = new BookmarksStore(dir);
    s.add("https://secret.example/", "Secret");
    s.setHidden(["https://secret.example/"], true);
    s.add("https://secret.example/", "Again", false);
    expect(s.list().map((b) => b.hidden).sort()).toEqual([false, true]);
    s.add("https://secret.example/", "Third");
    expect(s.list()).toHaveLength(2);
    s.setFolder(["https://secret.example/"], "f1", false);
    expect(s.list().find((b) => b.hidden)?.folderId).toBeNull();
    s.removeByUrls(["https://secret.example/"], false);
    expect(s.list()).toEqual([expect.objectContaining({ hidden: true, title: "Secret" })]);
  });

  it("a blank rename changes nothing", () => {
    const s = new BookmarksStore(dir);
    s.add("https://a.test/", "A");
    s.renameByUrl("https://a.test/", "   ");
    expect(s.list()[0].title).toBe("A");
  });
  it("search is newest first, case-insensitive and limited", () => {
    const s = new BookmarksStore(dir);
    s.replaceAll([
      { id: "1", url: "https://one.test", title: "Rust book", createdAt: 1, hidden: false, folderId: null },
      { id: "2", url: "https://two.test", title: "rust blog", createdAt: 2, hidden: false, folderId: null },
      { id: "3", url: "https://three.test", title: "Cats", createdAt: 3, hidden: false, folderId: null },
    ]);
    expect(s.search("RUST", 10).map((b) => b.id)).toEqual(["2", "1"]);
    expect(s.search("", 1).map((b) => b.id)).toEqual(["3"]);
  });
  it("a corrupt file is set aside, not read as empty bookmarks silently", () => {
    fs.writeFileSync(path.join(dir, "bookmarks.json"), "{not json");
    expect(new BookmarksStore(dir).list()).toEqual([]);
    expect(fs.readdirSync(dir).some((f) => f.startsWith("bookmarks.json.corrupt-"))).toBe(true);
  });
  it("reads a file with a byte-order mark", () => {
    fs.writeFileSync(path.join(dir, "bookmarks.json"), "﻿" + JSON.stringify([{ id: "1", url: "https://a.test", title: "A", createdAt: 5 }]));
    expect(new BookmarksStore(dir).list()).toHaveLength(1);
  });
});

describe("FoldersStore", () => {
  it("keeps creation order, requires a name, reuses a same-named folder", () => {
    const s = new FoldersStore(dir);
    s.create("Music", false);
    s.create("Talks", false);
    expect(() => s.create("   ", false)).toThrow();
    expect(s.create("music", false).name).toBe("Music");
    expect(s.list().map((f) => f.name)).toEqual(["Music", "Talks"]);
    expect(s.create("Music", true).hidden).toBe(true);
  });
  it("refuses a rename or a move that collides, and a missing folder", () => {
    const s = new FoldersStore(dir);
    const a = s.create("A", false);
    s.create("B", false);
    expect(() => s.rename(a.id, "b")).toThrow(/already a folder/);
    expect(() => s.rename("nope", "X")).toThrow(/no longer exists/);
    s.create("A", true);
    expect(() => s.setHidden(a.id, true)).toThrow(/private folder/);
  });
});

describe("HiddenLock", () => {
  it("a profile with no password is open", () => {
    const l = new HiddenLock(dir);
    expect(l.isSet()).toBe(false);
    expect(l.isOpen()).toBe(true);
  });
  it("a password is required again in the next session", async () => {
    const l = new HiddenLock(dir);
    await l.setPassword(undefined, "hunter2");
    expect(l.isSet() && l.isOpen()).toBe(true);
    const next = new HiddenLock(dir);
    expect(next.isSet()).toBe(true);
    expect(next.isOpen()).toBe(false);
    expect(await next.unlock("wrong")).toBe(false);
    expect(next.isOpen()).toBe(false);
    expect(await next.unlock("hunter2")).toBe(true);
    expect(next.isOpen()).toBe(true);
    next.lock();
    expect(next.isOpen()).toBe(false);
  });
  it("a damaged lock file keeps the lock shut instead of opening it", async () => {
    fs.writeFileSync(path.join(dir, "hidden_lock.json"), '{"salt": "ab', "utf8");
    const l = new HiddenLock(dir);
    expect(l.isSet()).toBe(true);
    expect(l.isOpen()).toBe(false);
    expect(await l.unlock("anything")).toBe(false);
    await expect(l.setPassword(undefined, "new")).rejects.toThrow(/damaged/);
    l.forget();
    expect(l.isSet()).toBe(false);
    expect(l.isOpen()).toBe(true);
  });
  it("a damaged lock file stays shut on the next start too, not only the first", () => {
    const file = path.join(dir, "hidden_lock.json");
    fs.writeFileSync(file, '{"salt": "ab', "utf8");
    expect(new HiddenLock(dir).isOpen()).toBe(false);
    const again = new HiddenLock(dir);
    expect(again.isSet()).toBe(true);
    expect(again.isOpen()).toBe(false);
    expect(fs.existsSync(file)).toBe(true);
  });
  it("a lock file that says no password is still just open", () => {
    fs.writeFileSync(path.join(dir, "hidden_lock.json"), JSON.stringify({ salt: null, hash: null, kdf: "sha256-iter" }), "utf8");
    const l = new HiddenLock(dir);
    expect(l.isSet()).toBe(false);
    expect(l.isOpen()).toBe(true);
  });
  it("changing or removing the password needs the current one", async () => {
    const l = new HiddenLock(dir);
    await l.setPassword(undefined, "one");
    await expect(l.setPassword("bad", "two")).rejects.toThrow(/current password/);
    await l.setPassword("one", "two");
    expect(await new HiddenLock(dir).unlock("two")).toBe(true);
    await l.setPassword("two", undefined);
    expect(new HiddenLock(dir).isSet()).toBe(false);
  });
  it("opens a lock written by the old build (legacy SHA-256 chain) and upgrades it to Argon2id", async () => {
    const salt = randomBytes(16);
    let digest = createHash("sha256").update(salt).update("legacy-pw").digest();
    for (let i = 1; i < 200_000; i++) digest = createHash("sha256").update(salt).update(digest).digest();
    fs.writeFileSync(path.join(dir, "hidden_lock.json"), JSON.stringify({ salt: salt.toString("hex"), hash: digest.toString("hex") }));
    const l = new HiddenLock(dir);
    expect(await l.unlock("legacy-pw")).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "hidden_lock.json"), "utf8")).kdf).toBe("argon2id");
    expect(await new HiddenLock(dir).unlock("legacy-pw")).toBe(true);
  }, 30_000);
  it("forget drops the password and leaves it open", async () => {
    const l = new HiddenLock(dir);
    await l.setPassword(undefined, "x");
    l.forget();
    expect(l.isSet()).toBe(false);
    expect(l.isOpen()).toBe(true);
  });
});
