import { describe, expect, it } from "vitest";
import { bucketLabel, bucketStart, groupHistory, HistoryRange } from "./grouping";

function at(y: number, m: number, d: number, h = 12): number {
  return new Date(y, m - 1, d, h).getTime();
}

describe("bucketStart", () => {
  it("puts a week on the Monday before it", () => {
    expect(bucketStart(at(2026, 8, 19), "week")).toBe(at(2026, 8, 17, 0));
    expect(bucketStart(at(2026, 8, 23), "week")).toBe(at(2026, 8, 17, 0));
    expect(bucketStart(at(2026, 8, 24), "week")).toBe(at(2026, 8, 24, 0));
  });

  it("starts months and years at their first day", () => {
    expect(bucketStart(at(2026, 8, 19), "month")).toBe(at(2026, 8, 1, 0));
    expect(bucketStart(at(2026, 8, 19), "year")).toBe(at(2026, 1, 1, 0));
  });
});

describe("bucketLabel", () => {
  const now = at(2026, 8, 19);

  it("names the current bucket in each size", () => {
    const expected: Record<HistoryRange, string> = {
      day: "Today",
      week: "This week",
      month: "This month",
      year: "This year",
    };
    for (const range of Object.keys(expected) as HistoryRange[]) {
      expect(bucketLabel(bucketStart(now, range), range, now)).toBe(expected[range]);
    }
  });

  it("names the one before it, across boundaries of unequal length", () => {
    expect(bucketLabel(bucketStart(at(2026, 8, 18), "day"), "day", now)).toBe("Yesterday");
    expect(bucketLabel(bucketStart(at(2026, 8, 10), "week"), "week", now)).toBe("Last week");
    expect(bucketLabel(bucketStart(at(2026, 7, 4), "month"), "month", now)).toBe("Last month");
    expect(bucketLabel(bucketStart(at(2025, 3, 4), "year"), "year", now)).toBe("Last year");
    expect(bucketLabel(bucketStart(at(2026, 3, 2), "month"), "month", at(2026, 4, 1))).toBe(
      "Last month",
    );
  });

  it("dates anything older", () => {
    expect(bucketLabel(bucketStart(at(2024, 5, 6), "year"), "year", now)).toBe("2024");
    expect(bucketLabel(bucketStart(at(2026, 2, 6), "month"), "month", now)).toMatch(/2026/);
    expect(bucketLabel(bucketStart(at(2026, 1, 6), "week"), "week", now)).toMatch(/–/);
  });
});

describe("groupHistory", () => {
  const now = at(2026, 8, 19);
  const entries = [
    { url: "a", visitedAt: at(2026, 8, 19) },
    { url: "b", visitedAt: at(2026, 8, 18) },
    { url: "c", visitedAt: at(2025, 8, 18) },
  ];

  it("keeps the order it was given and does not merge across years", () => {
    const byDay = groupHistory(entries, "day", now);
    expect(byDay.map((g) => g.entries.map((e) => e.url))).toEqual([["a"], ["b"], ["c"]]);
    expect(byDay[1].key).not.toBe(byDay[2].key);
  });

  it("collapses into fewer, larger headings as the size grows", () => {
    expect(groupHistory(entries, "week", now).map((g) => g.entries.length)).toEqual([2, 1]);
    expect(groupHistory(entries, "month", now).map((g) => g.entries.length)).toEqual([2, 1]);
    expect(groupHistory(entries, "year", now).map((g) => g.label)).toEqual(["This year", "Last year"]);
  });
});
