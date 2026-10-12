import { describe, expect, it } from "vitest";
import { isPulledOut, reorderedBy } from "./dragManager";

/** Shorthand for "the pointer is in front of `id`". */
const before = (id: string, lastId: string) => ({ beforeId: id, lastId });
/** Shorthand for "the pointer is past the last rendered tab". */
const past = (lastId: string) => ({ beforeId: null, lastId });

describe("reorderedBy", () => {
  it("moves a tab in front of the one the pointer is over", () => {
    expect(reorderedBy(["a", "b", "c"], "c", before("a", "c"))).toEqual(["c", "a", "b"]);
    expect(reorderedBy(["a", "b", "c"], "a", before("c", "c"))).toEqual(["b", "a", "c"]);
  });

  it("moves a tab to the end when the pointer is past the last one", () => {
    expect(reorderedBy(["a", "b", "c"], "a", past("c"))).toEqual(["b", "c", "a"]);
  });

  // The strip renders fewer tabs than it reorders: a collapsed group's tabs
  // are in the id list with no element of their own. Anchoring on an index
  // into the rendered children put a tab dropped at the far right of the
  // strip in the middle of the real order.
  describe("with tabs that are in the list but not rendered", () => {
    // a [b c] d — b and c hidden inside a collapsed group, so the strip
    // renders a and d only.
    const ids = ["a", "b", "c", "d"];

    it("drops past the last rendered tab at the end, not just past it", () => {
      expect(reorderedBy(ids, "a", past("d"))).toEqual(["b", "c", "d", "a"]);
    });

    it("keeps the hidden tabs where they are when dropping in front", () => {
      expect(reorderedBy(ids, "d", before("a", "d"))).toEqual(["d", "a", "b", "c"]);
    });

    it("drops in front of a rendered tab that trails hidden ones", () => {
      // a [b c] d e, dragging e in front of d.
      expect(reorderedBy(["a", "b", "c", "d", "e"], "e", before("d", "e"))).toEqual([
        "a",
        "b",
        "c",
        "e",
        "d",
      ]);
    });
  });

  describe("reports no change rather than an identical order", () => {
    it("when the pointer is over the dragged tab's own place", () => {
      expect(reorderedBy(["a", "b", "c"], "b", before("b", "c"))).toBeNull();
      expect(reorderedBy(["a", "b", "c"], "c", past("c"))).toBeNull();
    });

    it("when the move would land it exactly where it already is", () => {
      expect(reorderedBy(["a", "b", "c"], "a", before("b", "c"))).toBeNull();
    });

    it("when the dragged tab is not in the list at all (closed mid-drag)", () => {
      expect(reorderedBy(["a", "b"], "gone", before("a", "b"))).toBeNull();
    });
  });
});

describe("isPulledOut", () => {
  // A horizontal strip across the top of the window.
  const strip = { left: 0, right: 800, top: 0, bottom: 36 };

  it("keeps a tab wobbling under the strip in the strip", () => {
    expect(isPulledOut(strip, 400, 60, "horizontal")).toBe(false);
  });

  it("lets a tab pulled well below the strip come away", () => {
    expect(isPulledOut(strip, 400, 120, "horizontal")).toBe(true);
  });

  it("treats past the ends as scrolling, not detaching", () => {
    expect(isPulledOut(strip, 1200, 20, "horizontal")).toBe(false);
  });

  it("detaches from a vertical list sideways only", () => {
    const list = { left: 0, right: 240, top: 0, bottom: 900 };
    expect(isPulledOut(list, 280, 400, "vertical")).toBe(false);
    expect(isPulledOut(list, 340, 400, "vertical")).toBe(true);
    expect(isPulledOut(list, 100, 1200, "vertical")).toBe(false);
  });
});
