/**
 * The page-side half of the CPU/RAM budgets.
 *
 * The script (`src-tauri/src/throttle/mod.rs`) is what actually slows a
 * background tab down: everything Rust decides ends as one call to
 * `window.__driftThrottle.setLevel`. It is read out of the Rust source
 * rather than copied here, so what is tested is what ships — the same
 * arrangement `webrtcLeak.test.ts` uses.
 *
 * The cases worth pinning down are the ones where a throttle can look like
 * it works while doing the wrong thing: forwarding a page's extra timer
 * arguments, leaving level 0 genuinely untouched, and giving the timers
 * back on the way down. Plus the one where it breaks a page outright —
 * `cancelAnimationFrame` handed a handle that came from a timer rather than
 * from a real frame request.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SOURCE = resolve("src-tauri/src/throttle/mod.rs");

function throttleScript(): string {
  const rust = readFileSync(SOURCE, "utf8");
  const marker = 'pub const THROTTLE_SCRIPT: &str = r#"';
  const start = rust.indexOf(marker);
  const end = rust.indexOf('"#;', start);
  if (start === -1 || end === -1) throw new Error("the throttle script is not where this expects");
  return rust.slice(start + marker.length, end);
}

/** A window stand-in carrying the calls the script wraps. */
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

/** What the natives were called with, in order. */
const calls = {
  timeout: [] as { delay: number; args: unknown[] }[],
  interval: [] as { delay: number; args: unknown[] }[],
  raf: 0,
  cleared: [] as number[],
  cancelled: [] as number[],
  posted: [] as unknown[],
};

let win: FakeWindow;

/** Runs the shipped script against a fresh fake window. */
function install(): FakeWindow {
  const fake: FakeWindow = {
    setTimeout: (_handler, delay = 0, ...args) => {
      calls.timeout.push({ delay, args });
      return 100 + calls.timeout.length;
    },
    setInterval: (_handler, delay = 0, ...args) => {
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
  // The script is written against the bare globals a page sees, so it is
  // run with `window` bound to the fake rather than being handed one.
  new Function("window", "performance", `${throttleScript()}`)(fake, fake.performance);
  return fake;
}

beforeEach(() => {
  calls.timeout = [];
  calls.interval = [];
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
    // The real frame scheduler, not a timer standing in for one.
    expect(calls.raf).toBe(1);
  });

  it("clamps timers to the level's floor, and only upwards", () => {
    win.__driftThrottle!.setLevel(1);
    win.setTimeout(() => {}, 16);
    win.setInterval(() => {}, 50);
    // Already slower than the floor: a page asking for one call a minute
    // must not be sped up to one a second.
    win.setTimeout(() => {}, 60_000);

    expect(calls.timeout.map((c) => c.delay)).toEqual([1000, 60_000]);
    expect(calls.interval.map((c) => c.delay)).toEqual([1000]);

    win.__driftThrottle!.setLevel(2);
    win.setTimeout(() => {}, 16);
    expect(calls.timeout[calls.timeout.length - 1].delay).toBe(5000);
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

    // No real frame was requested; a timer took its place.
    expect(calls.raf).toBe(0);
    expect(calls.timeout).toHaveLength(1);
    expect(calls.timeout[0].delay).toBe(500);
  });

  /** A page that cancels a frame it requested while throttled hands back a
   * handle that came from `setTimeout`. Passing that to the real
   * `cancelAnimationFrame` cancels nothing — and, since the two id spaces
   * are unrelated, may cancel some other frame that happens to share the
   * number. */
  it("cancels a throttled frame through the timer it really is", () => {
    win.__driftThrottle!.setLevel(1);
    const handle = win.requestAnimationFrame(() => {});
    win.cancelAnimationFrame(handle);

    expect(calls.cleared).toEqual([handle]);
    expect(calls.cancelled).toEqual([]);

    // A handle from a real frame request still goes to the real canceller.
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

  /** Rust can only reach a tab's top frame, so the level has to travel to
   * the iframes on its own — on an ad-heavy page they are most of the cost. */
  it("passes the level down to child frames", () => {
    win.__driftThrottle!.setLevel(2);
    expect(calls.posted).toEqual([{ __driftThrottleLevel: 2 }]);
  });
});
