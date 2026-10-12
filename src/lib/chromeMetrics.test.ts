import { describe, expect, it } from "vitest";
import {
  BOOKMARKS_BAR_HEIGHT_PX,
  COMPACT_ROW_TRIM_PX,
  CHROME_HEIGHT_PX,
  chromeHeightFor,
} from "./chromeMetrics";

/**
 * These numbers exist in two places on purpose — this file and
 * `layout_metrics` in src-tauri/src/state/browser_state.rs — because Rust
 * insets the native content webview while the chrome document lays itself
 * out independently. Any disagreement either overlaps the page or leaves a
 * transparent strip, so the arithmetic each option contributes is pinned
 * here.
 */
describe("chromeHeightFor", () => {
  it("matches the plain horizontal total with everything shown", () => {
    expect(chromeHeightFor("horizontal")).toBe(CHROME_HEIGHT_PX);
  });

  it("has no chrome rows at all in vertical mode", () => {
    // The bookmarks bar slides in over the page there instead of taking a row.
    expect(chromeHeightFor("vertical")).toBe(0);
    expect(chromeHeightFor("vertical", { showBookmarksBar: false })).toBe(0);
    expect(chromeHeightFor("vertical", { compactUi: true })).toBe(0);
  });

  it("removes exactly the bookmarks bar row when it is hidden", () => {
    expect(chromeHeightFor("horizontal", { showBookmarksBar: false })).toBe(
      CHROME_HEIGHT_PX - BOOKMARKS_BAR_HEIGHT_PX,
    );
  });

  it("trims every visible row in compact mode", () => {
    // Titlebar + toolbar + bookmarks bar = three rows.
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
