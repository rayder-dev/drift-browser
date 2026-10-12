import { describe, expect, it } from "vitest";
import { ChangelogEntry, groupByDay } from "./changelog";

const entry = (id: string, date: string, ...groups: [string, string[]][]): ChangelogEntry => ({
  id,
  date,
  groups: groups.map(([title, items]) => ({ title, items })),
});

describe("groupByDay", () => {
  it("puts entries of one date on one card", () => {
    const days = groupByDay([
      entry("b", "2026-10-06", ["Tabs", ["one"]]),
      entry("a", "2026-10-06", ["Window", ["two"]]),
      entry("c", "2026-10-05", ["Tabs", ["three"]]),
    ]);
    expect(days.map((d) => d.date)).toEqual(["2026-10-06", "2026-10-05"]);
    expect(days[0].groups.map((g) => g.title)).toEqual(["Tabs", "Window"]);
  });

  it("joins a heading that comes up twice in a day into one list", () => {
    const [day] = groupByDay([
      entry("b", "2026-10-06", ["Panel", ["first"]]),
      entry("a", "2026-10-06", ["Panel", ["second"]]),
    ]);
    expect(day.groups).toEqual([{ title: "Panel", items: ["first", "second"] }]);
  });

  it("does not list the same line twice", () => {
    const [day] = groupByDay([
      entry("b", "2026-10-06", ["Panel", ["same"]]),
      entry("a", "2026-10-06", ["Panel", ["same", "other"]]),
    ]);
    expect(day.groups[0].items).toEqual(["same", "other"]);
  });

  it("leaves the source entries alone", () => {
    const source = [entry("a", "2026-10-06", ["Panel", ["x"]]), entry("b", "2026-10-06", ["Panel", ["y"]])];
    groupByDay(source);
    expect(source[0].groups[0].items).toEqual(["x"]);
  });
});
