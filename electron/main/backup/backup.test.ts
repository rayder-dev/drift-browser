// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import * as archive from "./archive";
import * as crypto from "./crypto";
import { allowedPath, create, disarmPluginRegistry, inspect, restore, summary } from "./index";

const PASSWORD = "a decent password";
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "drift-backup-"));
const entry = (p: string, d: string | Buffer): archive.Entry => ({ path: p, data: Buffer.from(d) });

function profile(): string {
  const at = tmp();
  fs.writeFileSync(path.join(at, "bookmarks.json"), '[{"url":"https://a"}]');
  fs.writeFileSync(path.join(at, "settings.json"), '{"homepage":"https://b"}');
  fs.writeFileSync(path.join(at, "history.json"), "[]");
  fs.writeFileSync(path.join(at, "wallpaper.img"), Buffer.alloc(4096, 0xff));
  fs.writeFileSync(path.join(at, "wallpaper.type"), "image/png");
  fs.writeFileSync(path.join(at, "wallpaper.pos"), "20 80");
  fs.mkdirSync(path.join(at, "plugins", "reader"), { recursive: true });
  fs.writeFileSync(path.join(at, "plugins", "registry.json"), JSON.stringify({ installed: [{ id: "reader", enabled: true, grantedPermissions: ["tabs"] }] }));
  fs.writeFileSync(path.join(at, "plugins", "reader", "storage.json"), "{}");
  fs.mkdirSync(path.join(at, "browser-data", "Default"), { recursive: true });
  fs.writeFileSync(path.join(at, "browser-data", "Default", "Cookies"), Buffer.alloc(2048));
  fs.writeFileSync(path.join(at, "settings.corrupt-123"), "{");
  fs.writeFileSync(path.join(at, "page_index.json"), "[]");
  return at;
}

describe("archive", () => {
  it("everything packed comes back in order", () => {
    const read = archive.unpack(archive.pack([entry("settings.json", '{"a":1}'), entry("plugins/one/manifest.json", "{}"), entry("wallpaper.img", Buffer.alloc(5000, 0xff)), entry("empty.json", "")]));
    expect(read.map((e) => e.path)).toEqual(["settings.json", "plugins/one/manifest.json", "wallpaper.img", "empty.json"]);
    expect(read[0].data.toString()).toBe('{"a":1}');
    expect(read[2].data.length).toBe(5000);
    expect(archive.unpack(archive.pack([]))).toEqual([]);
  });
  it("a truncated archive is refused at every cut", () => {
    const packed = archive.pack([entry("settings.json", '{"a":1}')]);
    for (let cut = 1; cut < packed.length; cut++) expect(() => archive.unpack(packed.subarray(0, cut)), `cut ${cut}`).toThrow();
  });
  it("an impossible length is refused before it is allocated, a name that is not text too", () => {
    const big = Buffer.concat([Buffer.from([0, 4]), Buffer.from("path"), Buffer.from([0xff, 0xff, 0xff, 0xff])]);
    expect(() => archive.unpack(big)).toThrow(/larger/);
    expect(() => archive.unpack(Buffer.concat([Buffer.from([0, 2, 0xff, 0xfe]), Buffer.alloc(4)]))).toThrow();
  });
});

describe("crypto", () => {
  it("what goes in under a password comes back out under it", async () => {
    const file = await crypto.seal("correct horse battery", Buffer.from("the profile"));
    expect((await crypto.open("correct horse battery", file)).toString()).toBe("the profile");
    expect(file.subarray(0, 8).toString()).toBe("DRIFTBAK");
  });
  it("a wrong password, any changed byte, a truncated file and a stranger's file are all refused", async () => {
    const file = await crypto.seal("correct horse battery", Buffer.from("the profile"));
    await expect(crypto.open("wrong password!!", file)).rejects.toThrow(/password is wrong or the file has been damaged/);
    for (const at of [0, 8, 9, 12, 22, 40, file.length - 1]) {
      const bad = Buffer.from(file);
      bad[at] ^= 1;
      await expect(crypto.open("correct horse battery", bad), `byte ${at}`).rejects.toThrow();
    }
    await expect(crypto.open("correct horse battery", file.subarray(0, 30))).rejects.toThrow();
    await expect(crypto.open("correct horse battery", Buffer.from("not a backup at all, just text........"))).rejects.toThrow(/isn’t a Drift backup/);
  });
  it("a short password is refused and two seals of the same thing differ", async () => {
    await expect(crypto.seal("short", Buffer.from("x"))).rejects.toThrow(/at least 8/);
    const a = await crypto.seal("long enough pw", Buffer.from("x"));
    const b = await crypto.seal("long enough pw", Buffer.from("x"));
    expect(a.equals(b)).toBe(false);
  });
  it("a header asking for ruinous cost is refused", async () => {
    const file = Buffer.from(await crypto.seal("long enough pw", Buffer.from("x")));
    file.writeUInt32BE(4 * 1024 * 1024, 10);
    await expect(crypto.open("long enough pw", file)).rejects.toThrow(/settings this version won’t run/);
  });
});

describe("profile backup", () => {
  it("round-trips through a file", async () => {
    const source = profile();
    const file = await create(source, "Person 1", PASSWORD, "0.2.0");
    const target = tmp();
    const restored = await restore(target, PASSWORD, file);
    expect(restored.manifest.profileName).toBe("Person 1");
    expect(restored.manifest.appVersion).toBe("0.2.0");
    expect(fs.readFileSync(path.join(target, "bookmarks.json"), "utf8")).toBe('[{"url":"https://a"}]');
    expect(fs.readFileSync(path.join(target, "wallpaper.img")).length).toBe(4096);
    expect(fs.readFileSync(path.join(target, "wallpaper.pos"), "utf8")).toBe("20 80");
    expect(fs.readFileSync(path.join(target, "plugins", "reader", "storage.json"), "utf8")).toBe("{}");
  });
  it("leaves the engine's data, debris and caches behind", async () => {
    const target = tmp();
    await restore(target, PASSWORD, await create(profile(), "P", PASSWORD, "1"));
    for (const gone of ["browser-data", "settings.corrupt-123", "page_index.json"]) expect(fs.existsSync(path.join(target, gone))).toBe(false);
  });
  it("summary counts what a backup would hold", () => {
    const s = summary(profile());
    expect(s.files).toBe(8);
    expect(s.bytes).toBeGreaterThan(4096);
  });
  it("inspect reads the manifest without changing anything", async () => {
    const file = await create(profile(), "Work", PASSWORD, "1");
    const m = await inspect(PASSWORD, file);
    expect(m.profileName).toBe("Work");
    expect(m.fileCount).toBe(8);
    await expect(inspect("not the password", file)).rejects.toThrow();
  });
  it("a restore sets the old data aside rather than deleting it", async () => {
    const target = tmp();
    fs.writeFileSync(path.join(target, "bookmarks.json"), '[{"url":"https://old"}]');
    fs.writeFileSync(path.join(target, "unrelated.txt"), "stays");
    const restored = await restore(target, PASSWORD, await create(profile(), "P", PASSWORD, "1"));
    expect(fs.readFileSync(path.join(target, restored.rollback, "bookmarks.json"), "utf8")).toBe('[{"url":"https://old"}]');
    expect(fs.readFileSync(path.join(target, "bookmarks.json"), "utf8")).toBe('[{"url":"https://a"}]');
    expect(fs.readFileSync(path.join(target, "unrelated.txt"), "utf8")).toBe("stays");
  });
  it("restored plugins come back installed and off, with no permission held", async () => {
    const target = tmp();
    await restore(target, PASSWORD, await create(profile(), "P", PASSWORD, "1"));
    const registry = JSON.parse(fs.readFileSync(path.join(target, "plugins", "registry.json"), "utf8"));
    expect(registry.installed[0]).toMatchObject({ id: "reader", enabled: false, grantedPermissions: [] });
    expect(disarmPluginRegistry(Buffer.from("not json")).toString()).toBe("not json");
  });
  it("an entry outside the allowlist or reaching outside the folder refuses the whole restore, and nothing is touched", async () => {
    const target = tmp();
    fs.writeFileSync(path.join(target, "bookmarks.json"), "keep");
    for (const bad of ["../evil.json", "plugins/../../evil", "C:/Windows/x", "sub\\dir.json", "notes.txt", "/etc/passwd", "plugins//x", ".drift-backup.json2", "plugins/.. /evil", "plugins/x./y", "plugins/..."]) {
      const manifest = entry(".drift-backup.json", JSON.stringify({ createdAt: 1, appVersion: "1", profileName: "x", fileCount: 1 }));
      const file = await crypto.seal(PASSWORD, gzipSync(archive.pack([manifest, entry(bad, "x")])));
      await expect(restore(target, PASSWORD, file), bad).rejects.toThrow(/unexpected file/);
    }
    expect(fs.readFileSync(path.join(target, "bookmarks.json"), "utf8")).toBe("keep");
    expect(fs.readdirSync(target)).toEqual(["bookmarks.json"]);
    expect(() => allowedPath(target, "settings.json")).not.toThrow();
  }, 30_000);
  it("a backup without its contents list is refused", async () => {
    const file = await crypto.seal(PASSWORD, gzipSync(archive.pack([entry("settings.json", "{}")])));
    await expect(inspect(PASSWORD, file)).rejects.toThrow(/missing its contents list/);
  });
});
