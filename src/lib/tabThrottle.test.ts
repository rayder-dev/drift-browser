import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SOURCE = resolve("electron/main/injected/throttle.inject.js");

function throttleScript(): string {
  return readFileSync(SOURCE, "utf8");
}

interface FakeWindow {
  setTimeout: (_handler: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => number;
  setInterval: (_handler: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => number;
  clearTimeout: (handle: number) => void;
  requestAnimationFrame: (callback: (time: number) => void) => number;
  cancelAnimationFrame: (handle: number) => void;
  addEventListener: (type: string, listener: (event: unknown) => void) => void;
  frames: { postMessage: (data: unknown, origin: string) => void }[];
  performance: { now: () => number };
  __driftThrottle?: { setLevel: (level: number) => number; getLevel: () => number };
}

const calls = {
  timeout: [] as { delay: number; args: unknown[] }[],
  interval: [] as { delay: number; args: unknown[] }[],
  intervalHandlers: [] as (() => void)[],
  raf: 0,
  cleared: [] as number[],
  cancelled: [] as number[],
  posted: [] as unknown[],
};

let win: FakeWindow;

function install(): FakeWindow {
  const fake: FakeWindow = {
    setTimeout: (_handler, delay = 0, ...args) => {
      calls.timeout.push({ delay, args });
      return 100 + calls.timeout.length;
    },
    setInterval: (handler, delay = 0, ...args) => {
      calls.intervalHandlers.push(handler as () => void);
      calls.interval.push({ delay, args });
      return 200 + calls.interval.length;
    },
    clearTimeout: (handle) => {
      calls.cleared.push(handle);
    },
    requestAnimationFrame: () => {
      calls.raf += 1;
      return 300 + calls.raf;
    },
    cancelAnimationFrame: (handle) => {
      calls.cancelled.push(handle);
    },
    addEventListener: () => {},
    frames: [
      {
        postMessage: (data) => {
          calls.posted.push(data);
        },
      },
    ],
    performance: { now: () => 1234 },
  };
  new Function("window", "performance", `${throttleScript()}`)(fake, fake.performance);
  return fake;
}

beforeEach(() => {
  calls.timeout = [];
  calls.interval = [];
  calls.intervalHandlers = [];
  calls.raf = 0;
  calls.cleared = [];
  calls.cancelled = [];
  calls.posted = [];
  win = install();
});

describe("the tab throttle script", () => {
  it("leaves everything alone at level 0", () => {
    win.setTimeout(() => {}, 0);
    win.setInterval(() => {}, 16);
    win.requestAnimationFrame(() => {});

    expect(calls.timeout).toEqual([{ delay: 0, args: [] }]);
    expect(calls.interval).toEqual([{ delay: 16, args: [] }]);
    expect(calls.raf).toBe(1);
  });

  it("clamps timers to the level's floor, and only upwards", () => {
    win.__driftThrottle!.setLevel(1);
    win.setTimeout(() => {}, 16);
    win.setInterval(() => {}, 50);
    win.setTimeout(() => {}, 60_000);

    expect(calls.timeout.map((c) => c.delay)).toEqual([1000, 60_000]);
    expect(calls.interval.map((c) => c.delay)).toEqual([50]);

    win.__driftThrottle!.setLevel(2);
    win.setTimeout(() => {}, 16);
    expect(calls.timeout[calls.timeout.length - 1].delay).toBe(5000);
  });

  it("runs an interval made while throttled at full speed once the level is back to 0", () => {
    win.__driftThrottle!.setLevel(1);
    const handler = vi.fn();
    win.setInterval(handler, 16);
    const tick = calls.intervalHandlers[0];

    tick();
    tick();
    expect(handler).toHaveBeenCalledTimes(1);

    win.__driftThrottle!.setLevel(0);
    tick();
    tick();
    expect(handler).toHaveBeenCalledTimes(3);
  });

  it("keeps the extra arguments a page passes to its timers", () => {
    win.__driftThrottle!.setLevel(1);
    win.setTimeout(() => {}, 0, "a", 2);
    win.setInterval(() => {}, 0, { x: 1 });

    expect(calls.timeout[0].args).toEqual(["a", 2]);
    expect(calls.interval[0].args).toEqual([{ x: 1 }]);
  });

  it("runs animation callbacks off a slow timer while throttled", () => {
    win.__driftThrottle!.setLevel(1);
    const callback = vi.fn();
    win.requestAnimationFrame(callback);

    expect(calls.raf).toBe(0);
    expect(calls.timeout).toHaveLength(1);
    expect(calls.timeout[0].delay).toBe(500);
  });

  it("cancels a throttled frame through the timer it really is", () => {
    win.__driftThrottle!.setLevel(1);
    const handle = win.requestAnimationFrame(() => {});
    win.cancelAnimationFrame(handle);

    expect(calls.cleared).toEqual([handle]);
    expect(calls.cancelled).toEqual([]);

    win.__driftThrottle!.setLevel(0);
    const realHandle = win.requestAnimationFrame(() => {});
    win.cancelAnimationFrame(realHandle);
    expect(calls.cancelled).toEqual([realHandle]);
  });

  it("gives the timers back when the level returns to 0", () => {
    win.__driftThrottle!.setLevel(2);
    win.__driftThrottle!.setLevel(0);
    win.setTimeout(() => {}, 16);
    win.requestAnimationFrame(() => {});

    expect(calls.timeout.map((c) => c.delay)).toEqual([16]);
    expect(calls.raf).toBe(1);
    expect(win.__driftThrottle!.getLevel()).toBe(0);
  });

  it("refuses a level outside the range it can act on", () => {
    expect(win.__driftThrottle!.setLevel(9)).toBe(2);
    expect(win.__driftThrottle!.setLevel(-3)).toBe(0);
    expect(win.__driftThrottle!.setLevel(NaN)).toBe(0);
  });

  it("passes the level down to child frames", () => {
    win.__driftThrottle!.setLevel(2);
    expect(calls.posted).toEqual([{ __driftThrottleLevel: 2 }]);
  });
});
