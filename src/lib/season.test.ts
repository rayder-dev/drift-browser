import { describe, expect, it } from "vitest";
import { resolveSeason, seasonOf } from "./season";

describe("seasonOf", () => {
  it("runs December to February as winter, then spring, summer and autumn in threes", () => {
    const months = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((m) => seasonOf(new Date(2026, m, 15)));
    expect(months).toEqual([
      "winter", "winter",
      "spring", "spring", "spring",
      "summer", "summer", "summer",
      "autumn", "autumn", "autumn",
      "winter",
    ]);
  });

  it("changes on the first of the month, not in the middle", () => {
    expect(seasonOf(new Date(2026, 1, 28))).toBe("winter");
    expect(seasonOf(new Date(2026, 2, 1))).toBe("spring");
    expect(seasonOf(new Date(2026, 10, 30))).toBe("autumn");
    expect(seasonOf(new Date(2026, 11, 1))).toBe("winter");
  });
});

describe("resolveSeason", () => {
  it("follows the calendar on auto", () => {
    expect(resolveSeason("auto", new Date(2026, 6, 4))).toBe("summer");
  });

  it("keeps the plain bird when that is what was picked", () => {
    expect(resolveSeason("standard", new Date(2026, 11, 25))).toBe("standard");
  });

  it("keeps a pinned season whatever the date is", () => {
    expect(resolveSeason("winter", new Date(2026, 6, 4))).toBe("winter");
  });
});
