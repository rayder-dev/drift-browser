// @vitest-environment node
import { describe, expect, it } from "vitest";
import { layoutMetrics } from "./layout";

const base = { compactUi: false, showBookmarksBar: true, tabLayout: "horizontal" as const, sidebarWidth: 160, sidebarCollapsed: false };

describe("layoutMetrics", () => {
  it("horizontal tabs: title bar + toolbar + bookmarks bar across the top", () => {
    expect(layoutMetrics(base)).toEqual({ chromeHeight: 124, sidebarInset: 0 });
  });
  it("without the bookmarks bar that row is gone", () => {
    expect(layoutMetrics({ ...base, showBookmarksBar: false }).chromeHeight).toBe(88);
  });
  it("compact trims 12 px off each row", () => {
    expect(layoutMetrics({ ...base, compactUi: true }).chromeHeight).toBe(32 + 32 + 24);
    expect(layoutMetrics({ ...base, compactUi: true, showBookmarksBar: false }).chromeHeight).toBe(64);
  });
  it("vertical tabs: no rows on top, a sidebar on the left", () => {
    expect(layoutMetrics({ ...base, tabLayout: "vertical", sidebarWidth: 220 })).toEqual({ chromeHeight: 0, sidebarInset: 220 });
  });
  it("vertical tabs folded to icons: a narrow column, and the toolbar (with the bookmarks bar) across the top, compact", () => {
    expect(layoutMetrics({ ...base, tabLayout: "vertical", sidebarCollapsed: true })).toEqual({ chromeHeight: 32 + 24, sidebarInset: 52 });
    expect(layoutMetrics({ ...base, tabLayout: "vertical", sidebarCollapsed: true, showBookmarksBar: false }).chromeHeight).toBe(32);
    expect(layoutMetrics({ ...base, tabLayout: "vertical", sidebarCollapsed: true, compactUi: true }).chromeHeight).toBe(56);
  });
  it("the fold does nothing to horizontal tabs", () => {
    expect(layoutMetrics({ ...base, sidebarCollapsed: true })).toEqual({ chromeHeight: 124, sidebarInset: 0 });
  });
});
