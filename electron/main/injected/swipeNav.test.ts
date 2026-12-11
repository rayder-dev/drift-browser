// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const source = fs.readFileSync(path.join(__dirname, "swipeNav.inject.js"), "utf8");

type Wheel = { deltaX: number; deltaY: number; isTrusted: boolean; ctrlKey: boolean; defaultPrevented: boolean; target: unknown };

function page(target: unknown = { nodeType: 1, parentElement: null, scrollWidth: 0, clientWidth: 0, scrollLeft: 0 }) {
  const invoked: { direction: string }[] = [];
  let onWheel: (e: Wheel) => void = () => undefined;
  const root = { scrollWidth: 0, clientWidth: 0, scrollLeft: 0 };
  const win: Record<string, unknown> = {
    addEventListener: (type: string, fn: (e: Wheel) => void) => {
      if (type === "wheel") onWheel = fn;
    },
    __DRIFT__: { core: { invoke: (_c: string, args: { direction: string }) => void invoked.push(args) } },
  };
  win.top = win;
  const context = vm.createContext({
    window: win,
    document: { documentElement: root, body: {}, scrollingElement: root },
    getComputedStyle: (el: { overflowX?: string }) => ({ overflowX: el.overflowX ?? "visible" }),
    Date,
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: number) => clearTimeout(id),
  });
  vm.runInContext(source, context);
  const wheel = (deltaX: number, deltaY = 0) => onWheel({ deltaX, deltaY, isTrusted: true, ctrlKey: false, defaultPrevented: false, target });
  return { invoked, wheel };
}

describe("two-finger swipe navigation", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("goes back after a long swipe to the right, once for the whole gesture", () => {
    const p = page();
    vi.advanceTimersByTime(1000);
    for (let i = 0; i < 12; i++) {
      p.wheel(-40);
      vi.advanceTimersByTime(16);
    }
    expect(p.invoked).toEqual([{ direction: "back" }]);
  });

  it("goes forward after a swipe to the left, and a new gesture after a pause counts again", () => {
    const p = page();
    vi.advanceTimersByTime(1000);
    for (let i = 0; i < 8; i++) p.wheel(40);
    vi.advanceTimersByTime(600);
    for (let i = 0; i < 8; i++) p.wheel(40);
    expect(p.invoked).toEqual([{ direction: "forward" }, { direction: "forward" }]);
  });

  it("ignores a swipe that was still coasting when the page appeared", () => {
    const p = page();
    vi.advanceTimersByTime(100);
    for (let i = 0; i < 20; i++) {
      p.wheel(-40);
      vi.advanceTimersByTime(16);
    }
    expect(p.invoked).toEqual([]);
  });

  it("ignores scrolling down, short swipes and a page that can still scroll sideways", () => {
    const p = page();
    vi.advanceTimersByTime(1000);
    for (let i = 0; i < 30; i++) p.wheel(10, 40);
    vi.advanceTimersByTime(600);
    p.wheel(-60);
    vi.advanceTimersByTime(600);
    expect(p.invoked).toEqual([]);

    const scroller = page({ nodeType: 1, parentElement: null, overflowX: "auto", scrollWidth: 1000, clientWidth: 200, scrollLeft: 300 });
    vi.advanceTimersByTime(1000);
    for (let i = 0; i < 10; i++) scroller.wheel(-60);
    expect(scroller.invoked).toEqual([]);
  });
});
