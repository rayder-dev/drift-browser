import { describe, expect, it } from "vitest";
import { CENTRE, focusAfterDrag, focusAfterNudge, focusToCss, overflow } from "./imageFocus";

const PHOTO = { width: 4000, height: 2000 };
const SQUARE = { width: 1000, height: 1000 };

describe("overflow", () => {
  it("measures what the frame crops away", () => {
    expect(overflow(SQUARE, PHOTO)).toEqual({ width: 1000, height: 0 });
  });

  it("is nothing at all when the shapes match", () => {
    expect(overflow({ width: 800, height: 400 }, PHOTO)).toEqual({ width: 0, height: 0 });
  });

  it("answers zero rather than nonsense for a picture with no size", () => {
    expect(overflow(SQUARE, { width: 0, height: 0 })).toEqual({ width: 0, height: 0 });
  });
});

describe("focusAfterDrag", () => {
  it("moves the picture with the pointer, one pixel for one pixel", () => {
    expect(focusAfterDrag(CENTRE, 500, 0, SQUARE, PHOTO)).toEqual({ x: 0, y: 50 });
    expect(focusAfterDrag(CENTRE, -250, 0, SQUARE, PHOTO)).toEqual({ x: 75, y: 50 });
  });

  it("stops at the edge of the picture rather than past it", () => {
    expect(focusAfterDrag(CENTRE, 9000, 0, SQUARE, PHOTO).x).toBe(0);
    expect(focusAfterDrag(CENTRE, -9000, 0, SQUARE, PHOTO).x).toBe(100);
  });

  it("leaves an axis alone when the picture already fits it", () => {
    expect(focusAfterDrag(CENTRE, 0, 400, SQUARE, PHOTO)).toEqual({ x: 50, y: 50 });
  });

  it("survives being asked before the picture has loaded", () => {
    const stuck = focusAfterDrag(CENTRE, 40, 40, SQUARE, { width: 0, height: 0 });
    expect(stuck).toEqual(CENTRE);
  });
});

describe("focusAfterNudge", () => {
  it("steps in percentage points, whatever the picture's size", () => {
    expect(focusAfterNudge(CENTRE, -2, 0)).toEqual({ x: 48, y: 50 });
    expect(focusAfterNudge({ x: 1, y: 99 }, -5, 5)).toEqual({ x: 0, y: 100 });
  });
});

describe("focusToCss", () => {
  it("says it the way both properties read it", () => {
    expect(focusToCss({ x: 12.5, y: 80 })).toBe("12.5% 80%");
  });
});
