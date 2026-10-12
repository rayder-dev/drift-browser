import { describe, expect, it } from "vitest";
import { filterPaletteItems } from "./paletteFilter";

const items = [
  { label: "New tab" },
  { label: "History" },
  { label: "Open History page" },
];

describe("filterPaletteItems", () => {
  it("keeps only the items whose label contains the query, ignoring case", () => {
    expect(filterPaletteItems(items, "hist").map((i) => i.label)).toEqual(["History", "Open History page"]);
  });

  it("lists everything for a blank query", () => {
    expect(filterPaletteItems(items, "  ")).toHaveLength(3);
  });

  it("stops at 40 rows", () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ label: `tab ${i}` }));
    expect(filterPaletteItems(many, "tab")).toHaveLength(40);
    expect(filterPaletteItems(many, "")).toHaveLength(40);
  });
});
