import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cookiesToRemove, installExitCleanup, type SweepTargets } from "./exitCleanup";

function targets(on: boolean, keep: string[] = []) {
  const calls: string[] = [];
  let visits = [{ url: "https://kept.example/a" }, { url: "https://gone.example/b" }];
  const ses = {
    clearData: async (o: { dataTypes: string[] }) => void calls.push(`clearData:${o.dataTypes.join(",")}`),
    clearCache: async () => void calls.push("clearCache"),
    cookies: { get: async () => [], remove: async () => undefined },
  };
  const t: SweepTargets = {
    session: () => ses as never,
    history: {
      clearExceptHosts: (k) => {
        calls.push(`history:${k.join(",")}`);
        visits = visits.filter((v) => k.some((h) => v.url.includes(h)));
      },
      all: () => visits,
    },
    pageIndex: { retainUrls: (urls) => void calls.push(`index:${[...urls].join(",")}`) },
    settings: () => ({ clearDataOnExit: on, clearDataWhitelist: keep }),
  };
  return { t, calls };
}

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "drift-exit-"));

describe("clear on exit", () => {
  it("keeps the cookies of the kept sites and their subdomains, and only those", () => {
    const cookies = [{ domain: ".kept.example" }, { domain: "www.kept.example" }, { domain: "gone.example" }, { domain: ".notkept.example" }];
    expect(cookiesToRemove(cookies, ["kept.example"]).map((c) => c.domain)).toEqual(["gone.example", ".notkept.example"]);
    expect(cookiesToRemove(cookies, [])).toHaveLength(4);
  });

  it("holds the quit for the sweep, then lets it go once", async () => {
    const dir = tempDir();
    const { t, calls } = targets(true, ["kept.example"]);
    let listener: ((e: { preventDefault(): void }) => void) | null = null;
    let quits = 0;
    await installExitCleanup(t, dir, (l) => void (listener = l), () => void quits++);
    expect(fs.existsSync(path.join(dir, "exit-sweep-pending"))).toBe(true);
    let prevented = 0;
    listener!({ preventDefault: () => void prevented++ });
    await new Promise((r) => setTimeout(r, 20));
    expect(prevented).toBe(1);
    expect(quits).toBe(1);
    expect(calls).toContain("history:kept.example");
    expect(calls).toContain("index:https://kept.example/a");
    expect(calls).toContain("clearCache");
    expect(fs.existsSync(path.join(dir, "exit-sweep-pending"))).toBe(false);
    listener!({ preventDefault: () => void prevented++ });
    expect(prevented).toBe(1);
  });

  it("catches up at start on a run that ended without its sweep, and owes nothing with the setting off", async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "exit-sweep-pending"), "");
    const on = targets(true);
    await installExitCleanup(on.t, dir, () => undefined, () => undefined);
    expect(on.calls).toContain("clearData:cookies");

    const off = targets(false);
    await installExitCleanup(off.t, dir, () => undefined, () => undefined);
    expect(off.calls).toEqual([]);
    expect(fs.existsSync(path.join(dir, "exit-sweep-pending"))).toBe(false);
  });
});
