import { describe, expect, it } from "vitest";
import { SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH, sidebarStateFor } from "./SidebarResizeHandle";

describe("sidebarStateFor", () => {
  it("open list follows the pointer between the narrowest and the widest", () => {
    expect(sidebarStateFor(300, false)).toEqual({ width: 300, collapsed: false });
    expect(sidebarStateFor(9999, false)).toEqual({ width: SIDEBAR_MAX_WIDTH, collapsed: false });
  });

  it("sticks at the narrowest for a while before it folds", () => {
    expect(sidebarStateFor(SIDEBAR_MIN_WIDTH - 20, false)).toEqual({ width: SIDEBAR_MIN_WIDTH, collapsed: false });
    expect(sidebarStateFor(112, false)).toEqual({ width: SIDEBAR_MIN_WIDTH, collapsed: false });
    expect(sidebarStateFor(111, false)).toEqual({ width: SIDEBAR_MIN_WIDTH, collapsed: true });
  });

  it("folded list needs a firmer pull to open, and opens at the narrowest", () => {
    expect(sidebarStateFor(120, true)).toEqual({ width: SIDEBAR_MIN_WIDTH, collapsed: true });
    expect(sidebarStateFor(135, true)).toEqual({ width: SIDEBAR_MIN_WIDTH, collapsed: true });
    expect(sidebarStateFor(136, true)).toEqual({ width: SIDEBAR_MIN_WIDTH, collapsed: false });
    expect(sidebarStateFor(260, true)).toEqual({ width: 260, collapsed: false });
  });
});
