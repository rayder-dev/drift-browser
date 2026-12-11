// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Folder } from "../bookmarks/folders";
import type { Bookmark } from "../bookmarks/storage";
import type { HistoryEntry } from "../history/storage";
import { decode, encode, runSync, SyncState, syncDir, withHiddenFrom, withoutHidden, type SyncDeps } from "./index";
import { deriveTombstones, emptySnapshot, emptyTombstones, merge, prune, TOMBSTONE_TTL_MS, type DevicePayload, type Snapshot } from "./merge";

const NOW = 1_760_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
const bm = (id: string, url: string, created: number, extra: Partial<Bookmark> = {}): Bookmark => ({ id, url, title: url, createdAt: created, hidden: false, folderId: null, ...extra });
const folder = (id: string, name: string, created: number, extra: Partial<Folder> = {}): Folder => ({ id, name, createdAt: created, hidden: false, ...extra });
const visit = (url: string, at: number): HistoryEntry => ({ url, title: url, visitedAt: at });
const remote = (snap: Partial<Snapshot>, tombstones = emptyTombstones()): DevicePayload => ({ version: 1, deviceId: "other", deviceName: "Other", updatedAt: NOW, ...emptySnapshot(), ...snap, tombstones });
const snap = (s: Partial<Snapshot>): Snapshot => ({ ...emptySnapshot(), ...s });
const mergedOf = (local: Partial<Snapshot>, remotes: DevicePayload[], tombs = emptyTombstones()) => merge(snap(local), tombs, remotes, 5000).snapshot;

describe("merge", () => {
  it("a bookmark from each device ends up on both", () => {
    const a = mergedOf({ bookmarks: [bm("a", "https://a.example", NOW)] }, [remote({ bookmarks: [bm("b", "https://b.example", NOW)] })]);
    const b = mergedOf({ bookmarks: [bm("b", "https://b.example", NOW)] }, [remote({ bookmarks: [bm("a", "https://a.example", NOW)] })]);
    expect(a.bookmarks.map((x) => x.id).sort()).toEqual(["a", "b"]);
    expect(b.bookmarks.map((x) => x.id)).toEqual(a.bookmarks.map((x) => x.id));
  });
  it("the later edit wins, and a tie settles the same way on both devices", () => {
    const old = bm("a", "https://a.example", NOW - DAY, { title: "Old" });
    const edited = bm("a", "https://a.example", NOW - DAY, { title: "New", updatedAt: NOW });
    expect(mergedOf({ bookmarks: [old] }, [remote({ bookmarks: [edited] })]).bookmarks[0].title).toBe("New");
    const mine = bm("a", "https://a.example", NOW, { title: "Mine" });
    const theirs = bm("a", "https://a.example", NOW, { title: "Theirs" });
    const one = mergedOf({ bookmarks: [mine] }, [remote({ bookmarks: [theirs] })]);
    const two = mergedOf({ bookmarks: [theirs] }, [remote({ bookmarks: [mine] })]);
    expect(one.bookmarks[0].title).toBe(two.bookmarks[0].title);
  });
  it("a deletion outranks an older copy but not a newer re-creation", () => {
    const tombs = { ...emptyTombstones(), bookmarks: { a: NOW } };
    expect(mergedOf({}, [remote({ bookmarks: [bm("a", "https://a.example", NOW - DAY)] })], tombs).bookmarks).toEqual([]);
    expect(mergedOf({}, [remote({ bookmarks: [bm("a", "https://a.example", NOW - DAY, { updatedAt: NOW + 1 })] })], tombs).bookmarks).toHaveLength(1);
  });
  it("a deletion from a third device applies to a record two others had", () => {
    const tombs = { ...emptyTombstones(), history: { [`https://a.example\t5`]: NOW } };
    expect(mergedOf({ history: [visit("https://a.example", 5)] }, [remote({ history: [visit("https://a.example", 5)] })], tombs).history).toEqual([]);
  });
  it("the same page bookmarked on two devices is one bookmark with the later edit's title", () => {
    const m = mergedOf({ bookmarks: [bm("x", "https://p.example/#top", NOW - DAY, { title: "Old" })] }, [remote({ bookmarks: [bm("y", "https://p.example/", NOW - DAY + 1, { title: "Later", updatedAt: NOW })] })]);
    expect(m.bookmarks).toHaveLength(1);
    expect(m.bookmarks[0].title).toBe("Later");
  });
  it("two folders with one name become one, and bookmarks follow the keeper", () => {
    const m = mergedOf(
      { folders: [folder("f1", "Work", 1)], bookmarks: [bm("a", "https://a.example", 5, { folderId: "f1" })] },
      [remote({ folders: [folder("f2", "work", 2)], bookmarks: [bm("b", "https://b.example", 6, { folderId: "f2" })] })],
    );
    expect(m.folders.map((f) => f.id)).toEqual(["f1"]);
    expect(m.bookmarks.map((b) => b.folderId)).toEqual(["f1", "f1"]);
  });
  it("history is a union keyed by url and instant, the fuller title kept, oldest first and capped", () => {
    const m = merge(snap({ history: [visit("https://a", 3), { url: "https://b", title: "", visitedAt: 2 }] }), emptyTombstones(), [remote({ history: [{ url: "https://b", title: "Bee", visitedAt: 2 }, visit("https://c", 1)] })], 2).snapshot;
    expect(m.history.map((h) => h.visitedAt)).toEqual([2, 3]);
    expect(m.history[0].title).toBe("Bee");
  });
  it("merging in any order, any number of times, lands in the same place", () => {
    const a = snap({ bookmarks: [bm("a", "https://a.example", 1)], history: [visit("https://a", 1)] });
    const b = snap({ bookmarks: [bm("b", "https://b.example", 2)], history: [visit("https://b", 2)] });
    const ab = merge(a, emptyTombstones(), [remote(b)], 5000).snapshot;
    const ba = merge(b, emptyTombstones(), [remote(a)], 5000).snapshot;
    expect(JSON.stringify(ab)).toBe(JSON.stringify(ba));
    expect(JSON.stringify(merge(ab, emptyTombstones(), [remote(ba)], 5000).snapshot)).toBe(JSON.stringify(ab));
  });
  it("stats count what arrived and left locally", () => {
    const r = merge(snap({ bookmarks: [bm("a", "https://a.example", 1)] }), { ...emptyTombstones(), bookmarks: { a: NOW } }, [remote({ bookmarks: [bm("b", "https://b.example", 2)], history: [visit("https://z", 9)] })], 5000);
    expect(r.stats).toMatchObject({ bookmarksAdded: 1, bookmarksRemoved: 1, historyAdded: 1 });
  });
});

describe("tombstones", () => {
  it("are derived from what was published and is gone now, the oldest visits included (there is no history limit)", () => {
    const published = snap({ bookmarks: [bm("a", "https://a", 1), bm("b", "https://b", 1)], folders: [folder("f", "F", 1)], history: [visit("https://old", 1), visit("https://gone", 50), visit("https://kept", 60)] });
    const current = snap({ bookmarks: [bm("b", "https://b", 1)], history: [visit("https://early", 5), visit("https://kept", 60)] });
    const t = deriveTombstones(published, current, NOW);
    expect(Object.keys(t.bookmarks)).toEqual(["a"]);
    expect(Object.keys(t.folders)).toEqual(["f"]);
    expect(Object.keys(t.history).sort()).toEqual(["https://gone\t50", "https://old\t1"]);
  });
  it("are pruned after ninety days", () => {
    const t = { ...emptyTombstones(), bookmarks: { old: NOW - TOMBSTONE_TTL_MS - 1, fresh: NOW - DAY } };
    prune(t, NOW);
    expect(Object.keys(t.bookmarks)).toEqual(["fresh"]);
  });
});

describe("files", () => {
  const payload: DevicePayload = { version: 1, deviceId: "abc123", deviceName: "Desk", updatedAt: NOW, ...emptySnapshot(), tombstones: emptyTombstones() };
  it("a plain file round-trips; a sealed one does too, is not readable in the clear, and is skipped with the wrong passphrase", async () => {
    expect((await decode(await encode(payload, ""), ""))!.deviceId).toBe("abc123");
    const sealed = await encode(payload, "correct horse battery");
    expect(sealed.includes(Buffer.from("abc123"))).toBe(false);
    expect((await decode(sealed, "correct horse battery"))!.deviceId).toBe("abc123");
    expect(await decode(sealed, "the wrong one")).toBeNull();
    expect(await decode(sealed, "")).toBeNull();
  });
  it("the form is read off the bytes, and rubbish is skipped", async () => {
    expect(await decode(await encode(payload, ""), "a passphrase this file was not sealed with")).not.toBeNull();
    expect(await decode(Buffer.alloc(0), "")).toBeNull();
    expect(await decode(Buffer.from('{"half a fi'), "")).toBeNull();
  });
});

describe("hidden records", () => {
  it("stay off the published state and come back untouched", () => {
    const local = snap({ folders: [folder("p", "Private", 1, { hidden: true }), folder("v", "Visible", 2)], bookmarks: [bm("a", "https://a", 1), bm("h", "https://h", 2, { hidden: true }), bm("pf", "https://pf", 3, { folderId: "p" })] });
    const out = withoutHidden(local);
    expect(out.bookmarks.map((b) => b.id)).toEqual(["a"]);
    expect(out.folders.map((f) => f.id)).toEqual(["v"]);
    const back = withHiddenFrom(out, local);
    expect(back.bookmarks.map((b) => b.id).sort()).toEqual(["a", "h", "pf"]);
    expect(back.folders.map((f) => f.id).sort()).toEqual(["p", "v"]);
  });
});

describe("a hidden bookmark and an ordinary one of the same page", () => {
  it("stay two, and the hidden one stays hidden in its folder", () => {
    const out = mergedOf({ bookmarks: [bm("h", "https://same.test/", 1, { hidden: true, folderId: "p" }), bm("v", "https://same.test", 5)] }, []);
    expect(out.bookmarks.find((b) => b.id === "h")).toMatchObject({ hidden: true, folderId: "p" });
    expect(out.bookmarks.find((b) => b.id === "v")?.hidden).toBe(false);
  });
});

describe("two devices through one folder", () => {
  function device(folderPath: string, passphrase: string, bookmarks: Bookmark[], history: HistoryEntry[] = []) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "drift-dev-"));
    const store = { bookmarks, folders: [] as Folder[], history };
    const changed = { bookmarks: 0, history: 0 };
    const deps: SyncDeps = {
      bookmarks: { list: () => store.bookmarks.map((b) => ({ ...b })), replaceAll: (v) => void (store.bookmarks = v) },
      folders: { list: () => store.folders, replaceAll: (v) => void (store.folders = v) },
      history: { all: () => store.history, replaceAll: (v) => void (store.history = v) },
      settings: () => ({ syncEnabled: true, syncFolder: folderPath, syncPassphrase: passphrase, syncIntervalMinutes: 15 }),
      hiddenLockIsSet: () => false,
      changed: { bookmarks: () => void changed.bookmarks++, folders: () => undefined, history: () => void changed.history++, finished: () => undefined },
      deviceName: () => "test",
    };
    return { state: new SyncState(dataDir), deps, store, changed, dataDir };
  }

  it("converge, carry a deletion across and report unreadable files", async () => {
    const shared = fs.mkdtempSync(path.join(os.tmpdir(), "drift-shared-"));
    const a = device(shared, "", [bm("a", "https://a.example", 1)], [visit("https://a", 1)]);
    const b = device(shared, "", [bm("b", "https://b.example", 2)]);
    expect(a.state.deviceId).not.toBe(b.state.deviceId);

    await runSync(a.state, a.deps);
    const rb = await runSync(b.state, b.deps);
    expect(rb.peers).toBe(1);
    expect(rb.bookmarksAdded).toBe(1);
    expect(b.store.bookmarks.map((x) => x.id).sort()).toEqual(["a", "b"]);
    expect(b.store.history).toHaveLength(1);
    const ra = await runSync(a.state, a.deps);
    expect(a.store.bookmarks.map((x) => x.id).sort()).toEqual(["a", "b"]);
    expect(ra.bookmarksAdded).toBe(1);

    a.store.bookmarks = a.store.bookmarks.filter((x) => x.id !== "b");
    await runSync(a.state, a.deps);
    await runSync(b.state, b.deps);
    expect(b.store.bookmarks.map((x) => x.id)).toEqual(["a"]);

    fs.writeFileSync(path.join(syncDir(shared), "stranger.dsync"), "not json");
    expect((await runSync(a.state, a.deps)).unreadable).toBe(1);
  });
  it("with a passphrase the files are sealed, and a device with another passphrase counts them unreadable", async () => {
    const shared = fs.mkdtempSync(path.join(os.tmpdir(), "drift-shared-"));
    const a = device(shared, "correct horse battery", [bm("a", "https://a.example", 1)]);
    const b = device(shared, "some other phrase!!", [bm("b", "https://b.example", 2)]);
    await runSync(a.state, a.deps);
    const raw = fs.readFileSync(path.join(syncDir(shared), `${a.state.deviceId}.dsync`));
    expect(raw.subarray(0, 8).toString()).toBe("DRIFTBAK");
    const rb = await runSync(b.state, b.deps);
    expect(rb.peers).toBe(0);
    expect(rb.unreadable).toBe(1);
    expect(b.store.bookmarks.map((x) => x.id)).toEqual(["b"]);
  });
  it("plants nothing dangerous: a peer's javascript: bookmark never arrives", async () => {
    const shared = fs.mkdtempSync(path.join(os.tmpdir(), "drift-shared-"));
    const b = device(shared, "", [bm("b", "https://b.example", 2)]);
    const evil: DevicePayload = { version: 1, deviceId: "evil", deviceName: "x", updatedAt: NOW, ...emptySnapshot(), bookmarks: [bm("e", "javascript:alert(1)", 1)], history: [visit("javascript:alert(1)", 1)], tombstones: emptyTombstones() };
    fs.mkdirSync(syncDir(shared), { recursive: true });
    fs.writeFileSync(path.join(syncDir(shared), "evil.dsync"), JSON.stringify(evil));
    await runSync(b.state, b.deps);
    expect(b.store.bookmarks.map((x) => x.id)).toEqual(["b"]);
    expect(b.store.history).toEqual([]);
  });
  it("needs a folder", async () => {
    const d = device("  ", "", []);
    await expect(runSync(d.state, d.deps)).rejects.toThrow(/Choose a folder/);
  });
});
