import { describe, expect, it } from "vitest";
import { MIN_RATIO, dropOnto, layoutTree, leaf, leaves, removeLeaf, setDividerPosition, zoneAt, zoneRect, type SplitNode } from "./splitTree";

const two = (): SplitNode => dropOnto(leaf("a"), "b", "a", "right");

describe("dropping a tab on the edge of a pane", () => {
  it("cuts the pane in two, the dragged tab on the side it was dropped", () => {
    expect(leaves(dropOnto(leaf("a"), "b", "a", "right"))).toEqual(["a", "b"]);
    expect(leaves(dropOnto(leaf("a"), "b", "a", "left"))).toEqual(["b", "a"]);
    expect(leaves(dropOnto(leaf("a"), "b", "a", "bottom"))).toEqual(["a", "b"]);
    expect(leaves(dropOnto(leaf("a"), "b", "a", "top"))).toEqual(["b", "a"]);
    const { panes } = layoutTree(dropOnto(leaf("a"), "b", "a", "right"));
    expect(panes.map((p) => [p.tabId, p.rect.left, p.rect.width])).toEqual([["a", 0, 0.5], ["b", 0.5, 0.5]]);
    const rows = layoutTree(dropOnto(leaf("a"), "b", "a", "top")).panes;
    expect(rows.map((p) => [p.tabId, p.rect.top, p.rect.height])).toEqual([["b", 0, 0.5], ["a", 0.5, 0.5]]);
  });

  it("cuts a pane that is itself half of a split, so any arrangement can be built", () => {
    const three = dropOnto(two(), "c", "b", "bottom");
    const { panes } = layoutTree(three);
    expect(panes.map((p) => p.tabId)).toEqual(["a", "b", "c"]);
    expect(panes[1].rect).toEqual({ left: 0.5, top: 0, width: 0.5, height: 0.5 });
    expect(panes[2].rect).toEqual({ left: 0.5, top: 0.5, width: 0.5, height: 0.5 });
    const five = dropOnto(dropOnto(three, "d", "a", "bottom"), "e", "d", "right");
    expect(layoutTree(five).panes).toHaveLength(5);
  });

  it("moves a tab that is already in the split instead of copying it", () => {
    const three = dropOnto(two(), "c", "b", "bottom");
    const moved = dropOnto(three, "a", "c", "right");
    expect(leaves(moved).sort()).toEqual(["a", "b", "c"]);
    expect(layoutTree(moved).panes).toHaveLength(3);
  });

  it("dropping a tab on itself changes nothing", () => {
    const tree = two();
    expect(dropOnto(tree, "a", "a", "left")).toBe(tree);
  });
});

describe("the middle of a pane", () => {
  it("swaps two tabs that are both in the split", () => {
    expect(leaves(dropOnto(two(), "a", "b", "center"))).toEqual(["b", "a"]);
  });

  it("gives the pane to a tab from outside, and the tab it held leaves", () => {
    expect(leaves(dropOnto(two(), "c", "b", "center"))).toEqual(["a", "c"]);
  });
});

describe("closing a pane", () => {
  it("lets the neighbour fill the space, and leaves nothing when the last goes", () => {
    const three = dropOnto(two(), "c", "b", "bottom");
    const without = removeLeaf(three, "b");
    expect(layoutTree(without).panes.map((p) => [p.tabId, p.rect.width])).toEqual([["a", 0.5], ["c", 0.5]]);
    expect(removeLeaf(leaf("a"), "a")).toBeNull();
    expect(removeLeaf(null, "a")).toBeNull();
    const tree = two();
    expect(removeLeaf(tree, "zzz")).toBe(tree);
  });
});

describe("lines between panes", () => {
  it("follow the pointer within bounds, for the line being dragged only", () => {
    const three = dropOnto(two(), "c", "b", "bottom");
    const [vertical, horizontal] = layoutTree(three).dividers;
    expect(vertical.dir).toBe("v");
    expect(horizontal.dir).toBe("h");
    const moved = setDividerPosition(three, vertical.id, 0.7);
    expect(layoutTree(moved).panes[0].rect.width).toBeCloseTo(0.7);
    expect(layoutTree(moved).panes[1].rect.height).toBeCloseTo(0.5);
    const squeezed = setDividerPosition(three, vertical.id, 0.99);
    expect(layoutTree(squeezed).panes[0].rect.width).toBeCloseTo(1 - MIN_RATIO);
    const lower = setDividerPosition(three, horizontal.id, 0.8);
    const panes = layoutTree(lower).panes;
    expect(panes[1].rect.height).toBeCloseTo(0.8);
    expect(panes[2].rect.height).toBeCloseTo(0.2);
    expect(setDividerPosition(three, 9999, 0.5)).toBe(three);
  });

  it("a line inside a nested split runs along its own part of the area", () => {
    const three = dropOnto(two(), "c", "b", "bottom");
    const [, horizontal] = layoutTree(three).dividers;
    expect(horizontal.span).toEqual({ left: 0.5, top: 0, width: 0.5, height: 1 });
  });
});

describe("where on a pane a point is", () => {
  const pane = { left: 0.2, top: 0.1, width: 0.4, height: 0.8 };
  it("is an edge near the sides, and the middle otherwise", () => {
    expect(zoneAt(pane, 0.22, 0.5)).toBe("left");
    expect(zoneAt(pane, 0.58, 0.5)).toBe("right");
    expect(zoneAt(pane, 0.4, 0.12)).toBe("top");
    expect(zoneAt(pane, 0.4, 0.88)).toBe("bottom");
    expect(zoneAt(pane, 0.4, 0.5)).toBe("center");
  });

  it("shows the half a drop would take", () => {
    expect(zoneRect(pane, "left")).toEqual({ left: 0.2, top: 0.1, width: 0.2, height: 0.8 });
    expect(zoneRect(pane, "bottom")).toEqual({ left: 0.2, top: 0.5, width: 0.4, height: 0.4 });
    expect(zoneRect(pane, "center")).toEqual(pane);
  });
});
