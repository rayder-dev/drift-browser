import { describe, expect, it } from "vitest";
import { mergeWindowGroups, type TabGroup } from "./tabGroups";

const group = (id: string): TabGroup => ({ id, name: id, color: "blue", collapsed: false, tabIds: ["1"] });

describe("tab groups of several windows", () => {
  it("one window's groups do not replace another's, and an emptied window leaves the others", () => {
    const windows = new Map<string, TabGroup[]>([
      ["main", [group("a")]],
      ["win-2", [group("b"), group("c")]],
    ]);
    expect(mergeWindowGroups(windows).map((g) => g.id)).toEqual(["main", "win-2"].flatMap((w) => windows.get(w)!.map((g) => g.id)));
    windows.set("main", []);
    expect(mergeWindowGroups(windows).map((g) => g.id)).toEqual(["b", "c"]);
  });

  it("stays within the bound", () => {
    const many = Array.from({ length: 600 }, (_, i) => group(`g${i}`));
    expect(mergeWindowGroups(new Map([["main", many]]))).toHaveLength(500);
  });
});
