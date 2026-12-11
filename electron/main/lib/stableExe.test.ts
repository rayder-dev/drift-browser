// @vitest-environment node
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isInside, stableExePath, type ExeLookup } from "./stableExe";

const win = process.platform === "win32";
const p = (...parts: string[]) => path.join(win ? "C:\\" : "/", ...parts);
const base = (over: Partial<ExeLookup>): ExeLookup => ({ execPath: p("Apps", "Drift", "Drift.exe"), tempDir: p("Users", "x", "AppData", "Local", "Temp"), env: {}, exists: () => false, ...over });

describe("the program file a shortcut opens", () => {
  it("is this one when it is in a place that stays", () => {
    expect(stableExePath(base({}))).toBe(p("Apps", "Drift", "Drift.exe"));
  });
  it("is the portable bundle's own file when run from the temporary folder", () => {
    const real = p("Users", "x", "Desktop", "Drift.exe");
    const tmp = p("Users", "x", "AppData", "Local", "Temp");
    expect(stableExePath(base({ execPath: path.join(tmp, "3L1Radi", "Drift.exe"), env: { PORTABLE_EXECUTABLE_FILE: real }, exists: (f) => f === real }))).toBe(real);
  });
  it("is an installed copy when this one is in the temporary folder", () => {
    const tmp = p("Users", "x", "AppData", "Local", "Temp");
    const installed = path.join(p("Users", "x", "AppData", "Local"), "Programs", "Drift", "Drift.exe");
    const found = stableExePath(base({ execPath: path.join(tmp, "3L1Radi", "Drift.exe"), env: { LOCALAPPDATA: p("Users", "x", "AppData", "Local") }, exists: (f) => f === installed }));
    expect(found).toBe(installed);
  });
  it("is nothing when the only copy is in the temporary folder", () => {
    const tmp = p("Users", "x", "AppData", "Local", "Temp");
    expect(stableExePath(base({ execPath: path.join(tmp, "3L1Radi", "Drift.exe") }))).toBeNull();
  });
  it("tells inside from beside", () => {
    expect(isInside(p("a", "b", "c.exe"), p("a", "b"))).toBe(true);
    expect(isInside(p("a", "bc", "c.exe"), p("a", "b"))).toBe(false);
  });
});

describe("relaunchBrowser", () => {
  it("restarts this program as it is when it is in a place that stays", async () => {
    const { relaunchBrowser } = await import("./stableExe");
    const calls: unknown[] = [];
    relaunchBrowser((options) => void calls.push(options));
    expect(calls).toEqual([undefined]);
  });
});
