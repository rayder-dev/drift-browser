import { describe, expect, it } from "vitest";
import type { Display } from "electron";
import { buttonPoint } from "./taskbarPoint";

const bottomBar = { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1032 } } as Display;
const leftBar = { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 48, y: 0, width: 1872, height: 1080 } } as Display;
const hidden = { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1080 } } as Display;

describe("buttonPoint", () => {
  it("aims at the pointer when it is on the bar and nothing else is known", () => {
    expect(buttonPoint(bottomBar, { x: 700, y: 1050 })).toEqual({ x: 700, y: 1056 });
  });

  it("aims at the real button when the pointer is near it on the bar", () => {
    expect(buttonPoint(bottomBar, { x: 720, y: 1050 }, [{ x: 700, y: 1054 }])).toEqual({ x: 700, y: 1054 });
  });

  it("aims at the real button even when the pointer is on the bar far from it", () => {
    expect(buttonPoint(bottomBar, { x: 1300, y: 1050 }, [{ x: 700, y: 1054 }])).toEqual({ x: 700, y: 1054 });
  });

  it("takes the button nearest the pointer when there are several", () => {
    expect(buttonPoint(bottomBar, { x: 1000, y: 1050 }, [{ x: 200, y: 1054 }, { x: 900, y: 1054 }])).toEqual({ x: 900, y: 1054 });
  });

  it("goes to the real button when the pointer is not on the bar (the thumbnail above it)", () => {
    expect(buttonPoint(bottomBar, { x: 800, y: 900 }, [{ x: 700, y: 1054 }])).toEqual({ x: 700, y: 1054 });
  });

  it("goes to the middle of the bar when nothing is known and the pointer is elsewhere", () => {
    expect(buttonPoint(bottomBar, { x: 800, y: 300 })).toEqual({ x: 960, y: 1056 });
  });

  it("ignores buttons on another screen", () => {
    expect(buttonPoint(bottomBar, { x: 800, y: 300 }, [{ x: 2500, y: 1054 }])).toEqual({ x: 960, y: 1056 });
  });

  it("works along a bar on the side", () => {
    expect(buttonPoint(leftBar, { x: 800, y: 300 }, [{ x: 24, y: 400 }])).toEqual({ x: 24, y: 400 });
    expect(buttonPoint(leftBar, { x: 20, y: 600 })).toEqual({ x: 24, y: 600 });
  });

  it("aims at the bottom edge when the bar hides itself", () => {
    expect(buttonPoint(hidden, { x: 800, y: 300 })).toEqual({ x: 960, y: 1076 });
  });
});
