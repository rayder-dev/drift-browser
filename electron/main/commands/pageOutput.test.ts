// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WebContents } from "electron";
import { captureFullPage } from "./pageOutput";

function fakePage(heightOf: (scrolls: number) => number) {
  let scrolls = 0;
  let scrollY = 0;
  const tops: number[] = [];
  const wc = {
    executeJavaScript: async (expr: string): Promise<unknown> => {
      const top = /window\.scrollTo\(\{left:0,top:([\d.]+)/.exec(expr);
      if (top) {
        scrolls++;
        const max = Math.max(0, heightOf(scrolls) - 800);
        scrollY = Math.min(Number(top[1]), max);
        return { scrollHeight: heightOf(scrolls), scrollY };
      }
      if (expr.startsWith("({scrollWidth")) return { scrollWidth: 1200, scrollHeight: heightOf(0), innerHeight: 800, devicePixelRatio: 1, scrollY };
      if (expr.includes("new Promise")) return true;
      return undefined;
    },
    capturePage: async () => {
      tops.push(scrollY);
      return { toPNG: () => Buffer.from(String(scrollY)) };
    },
  } as unknown as WebContents;
  return { wc, tops };
}

describe("captureFullPage", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const run = async (heightOf: (n: number) => number) => {
    const { wc } = fakePage(heightOf);
    const pending = captureFullPage(wc);
    await vi.runAllTimersAsync();
    return pending;
  };

  it("takes a tile per screen down a page that stays as tall as it is", async () => {
    const out = await run(() => 2500);
    expect(out.tiles.map((t) => t.y)).toEqual([0, 800, 1600, 1700]);
    expect(out.pageHeight).toBe(2500);
  });

  it("never takes one place twice", async () => {
    const out = await run(() => 800);
    expect(out.tiles.map((t) => t.y)).toEqual([0]);
    const ys = (await run(() => 3000)).tiles.map((t) => t.y);
    expect(new Set(ys).size).toBe(ys.length);
  });

  it("goes on to the end of a page that grew while it was being scrolled", async () => {
    const out = await run((n) => (n < 5 ? 2000 : 4000));
    const last = out.tiles[out.tiles.length - 1];
    expect(last.y).toBe(3200);
    expect(out.pageHeight).toBe(4000);
    const ys = out.tiles.map((t) => t.y);
    expect([...ys].sort((a, b) => a - b)).toEqual(ys);
    expect(new Set(ys).size).toBe(ys.length);
  });
});
