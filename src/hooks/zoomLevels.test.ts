import { describe, expect, it } from "vitest";
import { nextZoomLevel, prevZoomLevel } from "./useZoom";

describe("zoom stepping", () => {
  it("steps up and down through the standard levels", () => {
    expect(nextZoomLevel(1)).toBe(1.1);
    expect(nextZoomLevel(1.1)).toBe(1.25);
    expect(prevZoomLevel(1)).toBe(0.9);
    expect(prevZoomLevel(0.9)).toBe(0.8);
  });

  it("stops at the ends rather than running past them", () => {
    expect(nextZoomLevel(5)).toBe(5);
    expect(nextZoomLevel(9)).toBe(5);
    expect(prevZoomLevel(0.25)).toBe(0.25);
    expect(prevZoomLevel(0.1)).toBe(0.25);
  });

  it("snaps onto the ladder from a level in between", () => {
    expect(nextZoomLevel(1.05)).toBe(1.1);
    expect(prevZoomLevel(1.05)).toBe(1);
    expect(nextZoomLevel(0.42)).toBe(0.5);
    expect(prevZoomLevel(0.42)).toBe(0.33);
  });

  it("returns to exactly the same number after up-then-down", () => {
    let z = 1;
    for (let i = 0; i < 6; i++) z = nextZoomLevel(z);
    for (let i = 0; i < 6; i++) z = prevZoomLevel(z);
    expect(z).toBe(1);
  });

  it("reaches the ceiling in a handful of presses, not forty", () => {
    let z = 1;
    let presses = 0;
    while (z < 5 && presses < 100) {
      z = nextZoomLevel(z);
      presses++;
    }
    expect(z).toBe(5);
    expect(presses).toBeLessThanOrEqual(10);
  });
});
