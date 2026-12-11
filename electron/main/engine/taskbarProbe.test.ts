import { describe, expect, it } from "vitest";
import { parseButtons } from "./taskbarProbe";

const same = (p: { x: number; y: number }) => p;

describe("parseButtons", () => {
  it("gives the middle of each button", () => {
    expect(parseButtons("1271,1032,44,48", same)).toEqual([{ x: 1293, y: 1056 }]);
  });

  it("reads several buttons, one per taskbar", () => {
    expect(parseButtons("1271,1032,44,48;100,2112,44,48", same)).toEqual([
      { x: 1293, y: 1056 },
      { x: 122, y: 2136 },
    ]);
  });

  it("converts through the screen's own scale", () => {
    expect(parseButtons("200,100,50,50", (p) => ({ x: p.x / 2, y: p.y / 2 }))).toEqual([{ x: 112.5, y: 62.5 }]);
  });

  it("gives nothing for no answer or for rubbish", () => {
    expect(parseButtons("", same)).toEqual([]);
    expect(parseButtons("a,b,c,d;1,2", same)).toEqual([]);
  });
});
