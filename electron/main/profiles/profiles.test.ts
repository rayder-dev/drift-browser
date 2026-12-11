// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProfilesStore } from "./profiles";

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "drift-profiles-"));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("ProfilesStore", () => {
  it("starts with one default profile and writes it", () => {
    const s = new ProfilesStore(root);
    expect(s.list()).toEqual([{ id: "default", name: "Person 1", color: "#5b8cff" }]);
    expect(s.activeId()).toBe("default");
    expect(fs.existsSync(path.join(root, "profiles.json"))).toBe(true);
  });

  it("creates, renames and persists across a reload", () => {
    const s = new ProfilesStore(root);
    const p = s.create("Work");
    s.rename(p.id, "Office");
    const again = new ProfilesStore(root);
    expect(again.list().map((x) => x.name)).toEqual(["Person 1", "Office"]);
  });

  it("never removes the last profile", () => {
    const s = new ProfilesStore(root);
    expect(s.remove("default")).toBe(false);
    expect(s.list()).toHaveLength(1);
  });

  it("removing the active profile falls back to the first and leaves its folder marked, to be swept at the next launch", () => {
    const s = new ProfilesStore(root);
    const p = s.create("Work");
    s.setActive(p.id);
    fs.mkdirSync(s.dirOf(p.id), { recursive: true });
    fs.writeFileSync(path.join(s.dirOf(p.id), "history.json"), "[]");
    expect(s.remove(p.id)).toBe(true);
    expect(s.activeId()).toBe("default");
    expect(fs.existsSync(s.dirOf(p.id))).toBe(true);
    s.sweepRemoved();
    expect(fs.existsSync(s.dirOf(p.id))).toBe(false);
  });

  it("an unknown active id in the file falls back to the first profile", () => {
    fs.writeFileSync(path.join(root, "profiles.json"), JSON.stringify({ profiles: [{ id: "a", name: "A", color: "#000" }], activeId: "gone" }));
    expect(new ProfilesStore(root).activeId()).toBe("a");
  });

  it("an id that is not one folder name touches nothing", () => {
    const keep = path.join(root, "profiles", "keep");
    fs.mkdirSync(keep, { recursive: true });
    fs.writeFileSync(path.join(root, "profiles.json"), JSON.stringify({ profiles: [{ id: "../x", name: "bad", color: "#000" }, { id: "ok", name: "ok", color: "#000" }], activeId: "ok" }));
    const s = new ProfilesStore(root);
    expect(s.list().map((p) => p.id)).toEqual(["ok"]);
    expect(fs.existsSync(keep)).toBe(true);
  });

  it("the sweep takes marked folders and never the active one", () => {
    const s = new ProfilesStore(root);
    for (const id of ["marked", "default", "unmarked"]) fs.mkdirSync(path.join(root, "profiles", id), { recursive: true });
    fs.writeFileSync(path.join(root, "profiles", "marked", ".removed"), "");
    fs.writeFileSync(path.join(root, "profiles", "default", ".removed"), "");
    s.sweepRemoved();
    expect(fs.existsSync(path.join(root, "profiles", "marked"))).toBe(false);
    expect(fs.existsSync(path.join(root, "profiles", "default"))).toBe(true);
    expect(fs.existsSync(path.join(root, "profiles", "unmarked"))).toBe(true);
  });
});
