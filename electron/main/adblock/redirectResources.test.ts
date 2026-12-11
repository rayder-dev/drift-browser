// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fetchRedirectResources, mergeResources, readFetchedResources, resourcesDue, MAX_AGE_MS } from "./redirectResources";

const res = (name: string, content = "x") => ({ name, aliases: [], kind: { mime: "text/plain" }, content });
const many = (n: number) => Array.from({ length: n }, (_, i) => res(`r${i}.js`));
const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "redir-"));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const listing = JSON.stringify([{ name: "a.gif", type: "file" }, { name: "../evil", type: "file" }, { name: "sub", type: "dir" }]);
const answer = (url: string): Buffer => Buffer.from(url.includes("api.github.com") ? listing : "data");

describe("redirect resources", () => {
  it("replace those of the same name, add new ones, and leave the rest", () => {
    const merged = mergeResources([res("a", "old"), res("drift.fn", "mine")], [res("a", "new"), res("b", "added")]) as { name: string; content: string }[];
    expect(merged.map((r) => `${r.name}:${r.content}`)).toEqual(["a:new", "drift.fn:mine", "b:added"]);
  });

  it("are saved once assembled, and only files with a plain name are fetched", async () => {
    const dir = tmp();
    const fetched: string[] = [];
    const changed = await fetchRedirectResources(dir, async (u) => (fetched.push(u), answer(u)), () => many(40), 1000);
    expect(changed).toBe(true);
    expect(fetched.filter((u) => u.includes("/web_accessible_resources/"))).toEqual(["https://raw.githubusercontent.com/gorhill/uBlock/master/src/web_accessible_resources/a.gif"]);
    expect(readFetchedResources(dir)).toHaveLength(40);
    expect(fs.existsSync(path.join(dir, "redirect-work"))).toBe(false);
    expect(resourcesDue(dir, 1000 + MAX_AGE_MS - 1)).toBe(false);
    expect(resourcesDue(dir, 1000 + MAX_AGE_MS)).toBe(true);
  });

  it("keep what was saved when the result is too small", async () => {
    const dir = tmp();
    await fetchRedirectResources(dir, async (u) => answer(u), () => many(40), 1000);
    await expect(fetchRedirectResources(dir, async (u) => answer(u), () => many(3), 2000)).rejects.toThrow();
    expect(readFetchedResources(dir)).toHaveLength(40);
    expect(resourcesDue(dir, 1500)).toBe(false);
  });

  it("are read as nothing when there are none", () => {
    expect(readFetchedResources(tmp())).toEqual([]);
    expect(resourcesDue(tmp(), 5)).toBe(true);
  });
});
