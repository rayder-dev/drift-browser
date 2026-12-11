import { describe, expect, it } from "vitest";
import { isPulledOut, keepsLockedFirst, pullDirection, reorderedBy } from "./dragManager";

describe("keepsLockedFirst", () => {
  const pinned = new Set(["p1", "p2"]);

  it("accepts an order with the pinned tabs together at the front", () => {
    expect(keepsLockedFirst(["p1", "p2", "a", "b"], pinned)).toBe(true);
    expect(keepsLockedFirst(["p2", "p1", "a"], pinned)).toBe(true);
  });

  it("refuses an order that puts another tab in front of or among them", () => {
    expect(keepsLockedFirst(["a", "p1", "p2", "b"], pinned)).toBe(false);
    expect(keepsLockedFirst(["p1", "a", "p2"], pinned)).toBe(false);
  });

  it("accepts anything when nothing is pinned", () => {
    expect(keepsLockedFirst(["a", "b"], new Set())).toBe(true);
    expect(keepsLockedFirst(["a", "b"], undefined)).toBe(true);
  });

  it("is what keeps a tab dragged to the front from landing among the pinned ones", () => {
    const next = reorderedBy(["p1", "p2", "a", "b"], "b", { beforeId: "p1", lastId: "b" });
    expect(next).toEqual(["b", "p1", "p2", "a"]);
    expect(keepsLockedFirst(next ?? [], pinned)).toBe(false);
  });
});

const before = (id: string, lastId: string) => ({ beforeId: id, lastId });
const past = (lastId: string) => ({ beforeId: null, lastId });

describe("reorderedBy", () => {
  it("moves a tab in front of the one the pointer is over", () => {
    expect(reorderedBy(["a", "b", "c"], "c", before("a", "c"))).toEqual(["c", "a", "b"]);
    expect(reorderedBy(["a", "b", "c"], "a", before("c", "c"))).toEqual(["b", "a", "c"]);
  });

  it("moves a tab to the end when the pointer is past the last one", () => {
    expect(reorderedBy(["a", "b", "c"], "a", past("c"))).toEqual(["b", "c", "a"]);
  });

  describe("with tabs that are in the list but not rendered", () => {
    const ids = ["a", "b", "c", "d"];

    it("drops past the last rendered tab at the end, not just past it", () => {
      expect(reorderedBy(ids, "a", past("d"))).toEqual(["b", "c", "d", "a"]);
    });

    it("keeps the hidden tabs where they are when dropping in front", () => {
      expect(reorderedBy(ids, "d", before("a", "d"))).toEqual(["d", "a", "b", "c"]);
    });

    it("drops in front of a rendered tab that trails hidden ones", () => {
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

describe("pullDirection", () => {
  const strip = { left: 0, right: 800, top: 100, bottom: 136 };
  const list = { left: 0, right: 240, top: 0, bottom: 900 };

  it("sends a tab pulled down toward the page to a split", () => {
    expect(pullDirection(strip, 400, 250, "horizontal")).toBe("content");
    expect(pullDirection(list, 340, 400, "vertical")).toBe("content");
  });

  it("sends a tab pulled the other way to a window of its own", () => {
    expect(pullDirection(strip, 400, 20, "horizontal")).toBe("away");
    expect(pullDirection(list, -100, 400, "vertical")).toBe("away");
  });

  it("leaves a tab still in the strip alone", () => {
    expect(pullDirection(strip, 400, 120, "horizontal")).toBeNull();
  });
});

describe("isPulledOut", () => {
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
