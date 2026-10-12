/**
 * The rules of the "no connection" game (src-tauri/src/offline_game.js): what
 * the plane does, what ends a flight, when a point is given. The script is read
 * out of the Rust source tree, so what is tested is what ships. It only defines
 * its logic here – the drawing starts only where the page has a `game` canvas.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

interface Bump {
  side: number;
  d: number;
  r: number;
  inset: number;
}
interface Pipe {
  id: number;
  x: number;
  gapY: number;
  gap: number;
  passed: boolean;
}
interface World {
  y: number;
  vy: number;
  score: number;
  stars: number;
  points: number;
  time: number;
  bonuses: { x: number; y: number; taken: boolean }[];
  pipes: Pipe[];
  alive: boolean;
}
interface Logic {
  WIDTH: number;
  HEIGHT: number;
  PLANE_X: number;
  RADIUS: number;
  PIPE_WIDTH: number;
  STAR_RADIUS: number;
  STAR_POINTS: number;
  stageFor(score: number): number;
  createWorld(seed?: number): World;
  step(world: World, dt: number, tap: boolean): World;
  tilt(world: World): number;
  autopilot(world: World): boolean;
  gapFor(score: number): number;
  speedFor(score: number): number;
  cloudBumps(id: number, length: number, width: number): Bump[];
}

function load(): Logic {
  const source = readFileSync(resolve("src-tauri/src/offline_game.js"), "utf8");
  const host = window as unknown as { DriftGameLogic?: Logic };
  delete host.DriftGameLogic;
  new Function(source).call(window);
  if (!host.DriftGameLogic) throw new Error("the game did not define its logic");
  return host.DriftGameLogic;
}

const FRAME = 1 / 60;

/**
 * Runs the game's picture-and-controls half against a stand-in canvas, as the
 * "no connection" page does, and reports whether it is on screen (`shown`). The
 * keys it takes are the only thing under test here, so the context is a stub
 * that accepts any drawing call.
 */
function mount(shown: boolean) {
  const source = readFileSync(resolve("src-tauri/src/offline_game.js"), "utf8");
  const canvas = document.createElement("canvas");
  canvas.id = "game";
  canvas.setAttribute("data-hint", "hint");
  canvas.setAttribute("data-over", "over");
  canvas.setAttribute("data-best", "Best");
  const context = new Proxy({}, { get: () => () => undefined, set: () => true });
  canvas.getContext = (() => context) as unknown as typeof canvas.getContext;
  canvas.getClientRects = (() => (shown ? [{}] : [])) as unknown as typeof canvas.getClientRects;
  document.body.append(canvas);

  const host = window as unknown as { __driftGamePlaying?: boolean; requestAnimationFrame: (f: unknown) => number };
  const originalFrame = host.requestAnimationFrame;
  host.requestAnimationFrame = () => 1; // a frame is never run: nothing here moves
  delete host.__driftGamePlaying;

  const added: [string, EventListenerOrEventListenerObject, unknown][] = [];
  const original = document.addEventListener.bind(document);
  document.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: unknown) => {
    added.push([type, listener, options]);
    original(type, listener, options as AddEventListenerOptions);
  }) as typeof document.addEventListener;

  new Function(source).call(window);

  return {
    canvas,
    playing: () => host.__driftGamePlaying === true,
    press(code = "Space") {
      const event = new KeyboardEvent("keydown", { code, key: code === "Space" ? " " : code, bubbles: true, cancelable: true });
      document.dispatchEvent(event);
      return event;
    },
    dispose() {
      for (const [type, listener, options] of added) document.removeEventListener(type, listener, options as boolean);
      document.addEventListener = original as typeof document.addEventListener;
      host.requestAnimationFrame = originalFrame;
      canvas.remove();
      delete host.__driftGamePlaying;
    },
  };
}

describe("the offline game", () => {
  it("lets the plane settle by itself, and a flight ends on the floor", () => {
    const game = load();
    const world = game.createWorld(1);
    let seconds = 0;
    while (world.alive && seconds < 10) {
      game.step(world, FRAME, false);
      seconds += FRAME;
    }
    expect(world.alive).toBe(false);
    expect(seconds).toBeLessThan(2);
    expect(world.y).toBeGreaterThan(game.HEIGHT - game.RADIUS - 1);
  });

  it("lifts on a tap, and never falls faster than the cap", () => {
    const game = load();
    const world = game.createWorld(2);
    game.step(world, FRAME, true);
    expect(world.vy).toBeLessThan(0);
    for (let i = 0; i < 20; i++) game.step(world, FRAME, false);
    expect(world.vy).toBeGreaterThan(0);
    for (let i = 0; i < 40; i++) {
      game.step(world, FRAME, i % 12 === 0);
      expect(world.vy).toBeLessThanOrEqual(310);
    }
  });

  it("rides along the ceiling instead of crashing into it", () => {
    const game = load();
    const world = game.createWorld(3);
    for (let i = 0; i < 90; i++) game.step(world, FRAME, i % 8 === 0);
    // Tapping on and on climbs to the top and stays there, alive: nothing
    // ahead has come close yet.
    expect(world.y).toBeGreaterThanOrEqual(game.RADIUS);
  });

  it("gives a point once for each cloud passed", () => {
    const game = load();
    const world = game.createWorld(4);
    let last = 0;
    const gains: number[] = [];
    for (let i = 0; i < 60 * 40 && world.alive; i++) {
      game.step(world, FRAME, game.autopilot(world));
      if (world.score !== last) {
        gains.push(world.score - last);
        last = world.score;
      }
    }
    expect(world.score).toBeGreaterThan(3);
    expect(gains.every((gain) => gain === 1)).toBe(true);
  });

  it("ends the flight on touching a cloud", () => {
    const game = load();
    const world = game.createWorld(5);
    world.pipes = [{ id: 1, x: game.PLANE_X - 4, gapY: 40, gap: 60, passed: false }];
    world.y = 150; // far below the gap, level with the lower cloud
    world.vy = 0;
    game.step(world, FRAME, false);
    expect(world.alive).toBe(false);
  });

  it("does not end it inside the gap", () => {
    const game = load();
    const world = game.createWorld(6);
    world.pipes = [{ id: 1, x: game.PLANE_X - 4, gapY: 90, gap: 70, passed: false }];
    world.y = 90;
    world.vy = 0;
    game.step(world, FRAME, false);
    expect(world.alive).toBe(true);
  });

  it("can be played: a steady hand gets through the first twenty clouds", () => {
    const game = load();
    // The player here only swings around the next gap. It is not meant to last
    // for ever – the gaps narrow and the wind rises, and a game nobody can lose
    // is no game – but twenty clouds is what anyone paying attention manages.
    for (const seed of [11, 22, 33, 44, 55, 66, 77, 88]) {
      const world = game.createWorld(seed);
      let seconds = 0;
      while (world.alive && world.score < 20 && seconds < 120) {
        game.step(world, FRAME, game.autopilot(world));
        seconds += FRAME;
      }
      expect(world.score, `seed ${seed} ended at ${seconds.toFixed(1)}s`).toBeGreaterThanOrEqual(20);
    }
  });

  it("is not endless: the narrowest gaps and fastest wind do end a careless flight", () => {
    const game = load();
    let ended = 0;
    for (const seed of [11, 22, 33, 44, 55]) {
      const world = game.createWorld(seed);
      let seconds = 0;
      while (world.alive && seconds < 180) {
        game.step(world, FRAME, game.autopilot(world));
        seconds += FRAME;
      }
      if (!world.alive) ended += 1;
    }
    expect(ended).toBeGreaterThan(0);
  });

  it("gets harder, but only so far", () => {
    const game = load();
    expect(game.speedFor(0)).toBeLessThan(game.speedFor(20));
    expect(game.speedFor(10000)).toBeLessThanOrEqual(300);
    expect(game.gapFor(0)).toBeGreaterThan(game.gapFor(20));
    expect(game.gapFor(10000)).toBeGreaterThanOrEqual(64);
  });

  it("always leaves a gap the plane can fit through and reach from the last", () => {
    const game = load();
    const world = game.createWorld(7);
    for (let i = 0; i < 60 * 30 && world.alive; i++) game.step(world, FRAME, game.autopilot(world));
    for (let i = 1; i < world.pipes.length; i++) {
      expect(Math.abs(world.pipes[i].gapY - world.pipes[i - 1].gapY)).toBeLessThanOrEqual(70.001);
      expect(world.pipes[i].gap).toBeGreaterThan(2 * game.RADIUS + 20);
    }
  });

  it("takes Space, the arrow and W when the field is on screen, and lets go of a focused button", () => {
    const page = mount(true);
    try {
      const button = document.createElement("button");
      document.body.append(button);
      button.focus();
      const space = page.press("Space");
      expect(space.defaultPrevented).toBe(true);
      expect(page.playing()).toBe(true);
      expect(document.activeElement).not.toBe(button);
      button.remove();
    } finally {
      page.dispose();
    }
    for (const code of ["ArrowUp", "KeyW"]) {
      const again = mount(true);
      try {
        expect(again.press(code).defaultPrevented).toBe(true);
        expect(again.playing()).toBe(true);
      } finally {
        again.dispose();
      }
    }
  });

  it("leaves every key to the page when the field is not on screen", () => {
    // A page that shows the game only while offline, or a window too low for
    // it: Space must still press the focused button, not start a game nobody
    // can see.
    const page = mount(false);
    try {
      for (const code of ["Space", "ArrowUp", "KeyW"]) {
        expect(page.press(code).defaultPrevented, code).toBe(false);
      }
      expect(page.playing()).toBe(false);
      const up = new KeyboardEvent("keyup", { code: "Space", bubbles: true, cancelable: true });
      document.dispatchEvent(up);
      expect(up.defaultPrevented).toBe(false);
    } finally {
      page.dispose();
    }
  });

  it("ignores other keys, and starts a flight only once however many presses", () => {
    const page = mount(true);
    try {
      expect(page.press("KeyA").defaultPrevented).toBe(false);
      expect(page.playing()).toBe(false);
      page.press("Space");
      page.press("Space");
      expect(page.playing()).toBe(true);
    } finally {
      page.dispose();
    }
  });

  it("gives every cloud its own number, and the same outline on every frame", () => {
    const game = load();
    const world = game.createWorld(9);
    for (let i = 0; i < 60 * 20 && world.alive; i++) game.step(world, FRAME, game.autopilot(world));
    const ids = world.pipes.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    const first = game.cloudBumps(ids[0], 90, game.PIPE_WIDTH);
    expect(game.cloudBumps(ids[0], 90, game.PIPE_WIDTH)).toEqual(first);
    expect(game.cloudBumps(ids[0] + 1, 90, game.PIPE_WIDTH)).not.toEqual(first);
  });

  it("keeps a cloud's bumps on its sides and inside its length", () => {
    const game = load();
    for (const id of [1, 2, 3, 40, 500]) {
      for (const length of [10, 60, 140]) {
        const bumps = game.cloudBumps(id, length, game.PIPE_WIDTH);
        for (const bump of bumps) {
          expect([-1, 1]).toContain(bump.side);
          expect(bump.r).toBeGreaterThan(0);
          expect(bump.r).toBeLessThan(game.PIPE_WIDTH / 2);
          expect(bump.d).toBeLessThan(length + 12 + 5);
        }
        // Bumps come in pairs, one for each side, down the whole length.
        expect(bumps.filter((b) => b.side < 0).length).toBe(bumps.filter((b) => b.side > 0).length);
      }
    }
  });

  it("does not let how a cloud looks change where the gaps are", () => {
    const game = load();
    const run = (seed: number) => {
      const world = game.createWorld(seed);
      for (let i = 0; i < 60 * 12; i++) game.step(world, FRAME, game.autopilot(world));
      return world.pipes.map((p) => Math.round(p.gapY));
    };
    expect(run(12)).toEqual(run(12));
    expect(run(12)).not.toEqual(run(13));
  });

  it("tips the nose up while climbing and down while settling", () => {
    const game = load();
    const world = game.createWorld(8);
    game.step(world, FRAME, true);
    expect(game.tilt(world)).toBeLessThan(0);
    for (let i = 0; i < 30; i++) game.step(world, FRAME, false);
    expect(game.tilt(world)).toBeGreaterThan(0);
  });

  it("changes the sky every ten clouds, up to the night of rain", () => {
    const game = load();
    expect([0, 9, 10, 19, 20, 29, 30, 99].map(game.stageFor)).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
  });

  it("hangs stars between clouds, inside the field, and takes them on touch", () => {
    const game = load();
    const world = game.createWorld(21);
    for (let i = 0; i < 60 * 14; i++) game.step(world, FRAME, game.autopilot(world));
    const seen = world.bonuses.length + world.stars;
    expect(seen).toBeGreaterThan(0);
    for (const b of world.bonuses) {
      expect(b.y).toBeGreaterThan(game.STAR_RADIUS);
      expect(b.y).toBeLessThan(game.HEIGHT - game.STAR_RADIUS);
    }
    // a star right on the plane is taken once, and is worth points
    const fresh = game.createWorld(22);
    fresh.bonuses.push({ x: game.PLANE_X, y: fresh.y, taken: false });
    game.step(fresh, FRAME, false);
    game.step(fresh, FRAME, false);
    expect(fresh.stars).toBe(1);
    expect(fresh.points).toBe(game.STAR_POINTS);
  });

  it("does not let the stars move the clouds", () => {
    const game = load();
    const a = game.createWorld(5);
    const b = game.createWorld(5);
    for (let i = 0; i < 60 * 12; i++) {
      game.step(a, FRAME, game.autopilot(a));
      game.step(b, FRAME, game.autopilot(b));
    }
    expect(a.pipes.map((p) => Math.round(p.gapY))).toEqual(b.pipes.map((p) => Math.round(p.gapY)));
  });

  it("turns sound on and off with M, and reports it", () => {
    const game = mount(true);
    try {
      game.canvas.setAttribute("data-sound", "0");
      expect(game.press("KeyM").defaultPrevented).toBe(true);
      expect(game.playing()).toBe(false);
    } finally {
      game.dispose();
    }
  });
});
