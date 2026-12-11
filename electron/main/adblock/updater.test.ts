// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fetchLists, isDue, lastUpdate, looksLikeList, MAX_AGE_MS, readFetchedLists, type ListSource } from "./updater";

const sources: ListSource[] = [
  { file: "a.txt", url: "https://x/a", title: "Alpha" },
  { file: "b.txt", url: "https://x/b", title: "Beta" },
];
const list = (title: string, extra = "") => `[Adblock Plus 2.0]\n! Title: ${title}\n${"||ads.example^\n".repeat(20000)}${extra}`;
const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "lists-"));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

describe("filter list updates", () => {
  it("only takes a real list of the right name", () => {
    expect(looksLikeList(list("Alpha"), "Alpha")).toBe(true);
    expect(looksLikeList(list("Alpha"), "Beta")).toBe(false);
    expect(looksLikeList(list("Alpha").replace("[Adblock", "![Adblock"), "Alpha")).toBe(true);
    expect(looksLikeList(list("Alpha").split("\n").join("\r\n"), "Alpha")).toBe(true);
    expect(looksLikeList(list("Alphabet"), "Alpha")).toBe(false);
    expect(looksLikeList("<html>captive portal</html>".repeat(20000), "Alpha")).toBe(false);
    expect(looksLikeList("[Adblock Plus 2.0]\n! Title: Alpha\n", "Alpha")).toBe(false);
  });

  it("saves every list together and notes the time", async () => {
    const dir = tmp();
    const answers: Record<string, string> = { "https://x/a": list("Alpha"), "https://x/b": list("Beta") };
    expect(await fetchLists(dir, async (u) => answers[u], 1000, sources)).toBe(true);
    expect(lastUpdate(dir)).toBe(1000);
    expect(readFetchedLists(dir, sources)).toContain("! Title: Beta");
    expect(await fetchLists(dir, async (u) => answers[u], 2000, sources)).toBe(false);
    expect(lastUpdate(dir)).toBe(2000);
  });

  it("leaves the saved lists alone when one answer is wrong", async () => {
    const dir = tmp();
    const good: Record<string, string> = { "https://x/a": list("Alpha"), "https://x/b": list("Beta") };
    await fetchLists(dir, async (u) => good[u], 1000, sources);
    await expect(fetchLists(dir, async (u) => (u.endsWith("b") ? "oops" : list("Alpha", "||new.example^\n")), 5000, sources)).rejects.toThrow();
    expect(readFetchedLists(dir, sources)).not.toContain("new.example");
    expect(lastUpdate(dir)).toBe(1000);
  });

  it("is due when the last fetch is a day old or there was none", async () => {
    const dir = tmp();
    expect(isDue(dir, 5)).toBe(true);
    await fetchLists(dir, async (u) => list(u.endsWith("a") ? "Alpha" : "Beta"), 1000, sources);
    expect(isDue(dir, 1000 + MAX_AGE_MS - 1)).toBe(false);
    expect(isDue(dir, 1000 + MAX_AGE_MS)).toBe(true);
  });

  it("reads nothing when a list is missing", () => {
    expect(readFetchedLists(tmp(), sources)).toBeNull();
  });
});

describe("optional lists", () => {
  const withOptional: ListSource[] = [...sources, { file: "c.txt", url: "https://x/c", title: "Gamma", optional: true }];

  it("are kept when they come and left out when they do not, without holding the others back", async () => {
    const dir = tmp();
    const ok: Record<string, string> = { "https://x/a": list("Alpha"), "https://x/b": list("Beta"), "https://x/c": list("Gamma") };
    expect(await fetchLists(dir, async (u) => ok[u], 1000, withOptional)).toBe(true);
    expect(readFetchedLists(dir, withOptional)).toContain("! Title: Gamma");
    const dir2 = tmp();
    expect(await fetchLists(dir2, async (u) => (u.endsWith("c") ? Promise.reject(new Error("offline")) : ok[u]), 1000, withOptional)).toBe(true);
    const text = readFetchedLists(dir2, withOptional);
    expect(text).toContain("! Title: Beta");
    expect(text).not.toContain("! Title: Gamma");
    const dir3 = tmp();
    await fetchLists(dir3, async (u) => (u.endsWith("c") ? "<html></html>" : ok[u]), 1000, withOptional);
    expect(readFetchedLists(dir3, withOptional)).not.toContain("! Title: Gamma");
  });

  it("a required list that fails still fails the whole fetch", async () => {
    await expect(fetchLists(tmp(), async (u) => (u.endsWith("a") ? "oops" : list("Beta")), 1000, withOptional)).rejects.toThrow();
  });
});
