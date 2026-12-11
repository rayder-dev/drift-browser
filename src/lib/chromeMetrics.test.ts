import { describe, expect, it } from "vitest";
import {
  BOOKMARKS_BAR_HEIGHT_PX,
  COMPACT_ROW_TRIM_PX,
  CHROME_HEIGHT_PX,
  SIDEBAR_COLLAPSED_WIDTH_PX,
  TOOLBAR_HEIGHT_PX,
  chromeHeightFor,
  sidebarInsetFor,
} from "./chromeMetrics";

describe("chromeHeightFor", () => {
  it("matches the plain horizontal total with everything shown", () => {
    expect(chromeHeightFor("horizontal")).toBe(CHROME_HEIGHT_PX);
  });

  it("has no chrome rows at all in vertical mode", () => {
    expect(chromeHeightFor("vertical")).toBe(0);
    expect(chromeHeightFor("vertical", { showBookmarksBar: false })).toBe(0);
    expect(chromeHeightFor("vertical", { compactUi: true })).toBe(0);
  });

  it("folded vertical tabs: compact toolbar + bookmarks bar across the top, and the narrow column on the left", () => {
    const compactRows = TOOLBAR_HEIGHT_PX + BOOKMARKS_BAR_HEIGHT_PX - 2 * COMPACT_ROW_TRIM_PX;
    expect(chromeHeightFor("vertical", { sidebarCollapsed: true })).toBe(compactRows);
    expect(chromeHeightFor("vertical", { sidebarCollapsed: true, showBookmarksBar: false })).toBe(TOOLBAR_HEIGHT_PX - COMPACT_ROW_TRIM_PX);
    expect(chromeHeightFor("vertical", { sidebarCollapsed: true, compactUi: true })).toBe(compactRows);
    expect(chromeHeightFor("horizontal", { sidebarCollapsed: true })).toBe(CHROME_HEIGHT_PX);
    expect(sidebarInsetFor({ tabLayout: "vertical", sidebarWidth: 220, sidebarCollapsed: true })).toBe(SIDEBAR_COLLAPSED_WIDTH_PX);
    expect(sidebarInsetFor({ tabLayout: "vertical", sidebarWidth: 220, sidebarCollapsed: false })).toBe(220);
    expect(sidebarInsetFor({ tabLayout: "horizontal", sidebarWidth: 220, sidebarCollapsed: true })).toBe(0);
  });

  it("removes exactly the bookmarks bar row when it is hidden", () => {
    expect(chromeHeightFor("horizontal", { showBookmarksBar: false })).toBe(
      CHROME_HEIGHT_PX - BOOKMARKS_BAR_HEIGHT_PX,
    );
  });

  it("trims every visible row in compact mode", () => {
    expect(chromeHeightFor("horizontal", { compactUi: true })).toBe(
      CHROME_HEIGHT_PX - 3 * COMPACT_ROW_TRIM_PX,
    );
  });

  it("never goes negative or leaves a fractional pixel", () => {
    for (const compactUi of [true, false]) {
      for (const showBookmarksBar of [true, false]) {
        for (const layout of ["horizontal", "vertical"] as const) {
          const height = chromeHeightFor(layout, { compactUi, showBookmarksBar });
          expect(height).toBeGreaterThanOrEqual(0);
          expect(Number.isInteger(height)).toBe(true);
        }
      }
    }
  });
});
