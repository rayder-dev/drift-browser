/**
 * The anti-fingerprinting script, against stand-in canvas/audio/navigator
 * objects.
 *
 * jsdom has no real canvas, which does not matter: the script patches
 * prototypes and calls through to whatever the engine provided, so fakes of
 * the right shape drive every path. The script is read out of the Rust
 * source, so what is tested is what ships.
 *
 * The invariants worth pinning are the ones where a plausible-looking
 * implementation is useless or harmful: noise that changes between two reads
 * in the same page (detectable, and averageable away), noise that is the
 * same across pages (a fingerprint in its own right), alpha being touched
 * (visible), and audio buffers being noised twice over (compounding).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SOURCE = resolve("src-tauri/src/fingerprint.rs");

function noiseScript(enabled = true): string {
  const rust = readFileSync(SOURCE, "utf8");
  const start = rust.indexOf('const TEMPLATE: &str = r##"');
  const end = rust.indexOf('"##;', start);
  if (start === -1 || end === -1) throw new Error("the fingerprint script is not where this expects");
  return rust.slice(rust.indexOf('r##"', start) + 4, end).replace("__INITIAL_ENABLED__", String(enabled));
}

const WIDTH = 20;
const HEIGHT = 10;

/** Deterministic starting pixels, so any difference is the script's doing. */
function basePixels(): Uint8ClampedArray {
  const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 120;
    data[i + 1] = 130;
    data[i + 2] = 140;
    data[i + 3] = 255;
  }
  return data;
}

/**
 * A fresh window with the canvas/audio/navigator surfaces the script looks
 * for. Per install, because the script's own seed is per document and the
 * point of several tests is to compare two documents.
 */
function install(enabled = true) {
  class FakeImageData {
    constructor(
      public data: Uint8ClampedArray,
      public width: number,
      public height: number,
    ) {}
  }

  class FakeContext2D {
    pixels = basePixels();
    getImageData() {
      return new FakeImageData(this.pixels.slice(), WIDTH, HEIGHT);
    }
    putImageData(image: FakeImageData) {
      this.pixels = image.data.slice();
    }
    drawImage(source: FakeCanvas) {
      this.pixels = source.context.pixels.slice();
    }
  }

  class FakeCanvas {
    width = WIDTH;
    height = HEIGHT;
    context = new FakeContext2D();
    getContext() {
      return this.context;
    }
    toDataURL() {
      // Stands in for the encoder: the hash a fingerprinting script takes is
      // a function of the pixels, so the pixels are what this returns.
      return "data:," + Array.from(this.context.pixels).join(",");
    }
  }

  class FakeAudioBuffer {
    channel = new Float32Array(1000).fill(0.5);
    getChannelData() {
      return this.channel;
    }
  }

  class FakeNavigator {
    get hardwareConcurrency() {
      return 32;
    }
    get deviceMemory() {
      return 64;
    }
  }

  class FakeWebGL {
    getParameter(parameter: number) {
      if (parameter === 37445) return "NVIDIA Corporation";
      if (parameter === 37446) return "NVIDIA GeForce RTX 4090/PCIe/SSE2";
      return 0;
    }
  }

  const win: Record<string, unknown> = {
    HTMLCanvasElement: FakeCanvas,
    CanvasRenderingContext2D: FakeContext2D,
    AudioBuffer: FakeAudioBuffer,
    Navigator: FakeNavigator,
    WebGLRenderingContext: FakeWebGL,
    WebGL2RenderingContext: undefined,
    AnalyserNode: undefined,
    crypto: globalThis.crypto,
    document: { createElement: () => new FakeCanvas() },
  };
  new Function("window", noiseScript(enabled))(win);

  return {
    win,
    api: win.__driftFingerprint as { setEnabled(v: boolean): void },
    canvas: () => new FakeCanvas(),
    audio: () => new FakeAudioBuffer(),
    navigator: () => new FakeNavigator() as unknown as Navigator,
    gl: () => new FakeWebGL(),
  };
}

describe("canvas", () => {
  it("changes the pixels a fingerprinting script would hash", () => {
    const { canvas } = install();
    const untouched = "data:," + Array.from(basePixels()).join(",");

    expect(canvas().toDataURL()).not.toBe(untouched);
  });

  it("gives the same answer twice within one document", () => {
    // Two different answers is a detectable countermeasure, and lets a site
    // average the noise away over enough reads.
    const { canvas } = install();
    const c = canvas();

    expect(c.toDataURL()).toBe(c.toDataURL());
  });

  it("gives different answers in two different documents", () => {
    // A seed that persisted would be the identifier this exists to prevent,
    // just moved somewhere else.
    const a = install().canvas().toDataURL();
    const b = install().canvas().toDataURL();

    expect(a).not.toBe(b);
  });

  it("never touches the alpha channel", () => {
    // A pixel whose transparency shifts can become visible, and code that
    // tests `alpha === 255` for opacity would start failing.
    const { canvas } = install();
    const pixels = canvas().toDataURL().slice("data:,".length).split(",").map(Number);

    for (let i = 3; i < pixels.length; i += 4) {
      expect(pixels[i]).toBe(255);
    }
  });

  it("leaves the image visually intact", () => {
    // Every channel within one unit of where it started: invisible to the
    // eye, and to anything measuring the picture rather than hashing it.
    const { canvas } = install();
    const pixels = canvas().toDataURL().slice("data:,".length).split(",").map(Number);
    const expected = [120, 130, 140, 255];

    for (let i = 0; i < pixels.length; i++) {
      expect(Math.abs(pixels[i] - expected[i % 4])).toBeLessThanOrEqual(1);
    }
  });

  it("leaves the original canvas alone", () => {
    // The page may well go on drawing to it and showing it.
    const { canvas } = install();
    const c = canvas();
    c.toDataURL();

    expect(Array.from(c.context.pixels)).toEqual(Array.from(basePixels()));
  });

  it("passes everything through untouched when the setting is off", () => {
    const { canvas } = install(false);
    const untouched = "data:," + Array.from(basePixels()).join(",");

    expect(canvas().toDataURL()).toBe(untouched);
  });

  it("starts perturbing as soon as Rust flips the flag on an open tab", () => {
    const off = install(false);
    const untouched = off.canvas().toDataURL();
    off.api.setEnabled(true);

    expect(off.canvas().toDataURL()).not.toBe(untouched);
  });
});

describe("WebGL", () => {
  it("hides the real GPU vendor and model", () => {
    const { gl } = install();
    const context = gl();

    expect(context.getParameter(37445)).not.toContain("NVIDIA");
    expect(context.getParameter(37446)).not.toContain("4090");
  });

  it("answers with something plausible rather than blank", () => {
    // An empty string is as distinctive as the truth, and code branching on
    // the vendor should land on an ordinary path.
    const { gl } = install();

    expect(String(gl().getParameter(37445)).length).toBeGreaterThan(0);
  });

  it("leaves every other parameter alone", () => {
    const { gl } = install();

    expect(gl().getParameter(1)).toBe(0);
  });
});

describe("audio", () => {
  it("perturbs the samples a fingerprinting script would hash", () => {
    const { audio } = install();
    const buffer = audio();

    expect(Array.from(buffer.getChannelData())).not.toEqual(Array.from(new Float32Array(1000).fill(0.5)));
  });

  it("does not compound when the same buffer is read twice", () => {
    // A page may legitimately read one channel many times; noising it again
    // each time would drift the audio away from itself.
    const { audio } = install();
    const buffer = audio();
    const first = Array.from(buffer.getChannelData());
    const second = Array.from(buffer.getChannelData());

    expect(second).toEqual(first);
  });

  it("keeps the perturbation far below anything audible", () => {
    const { audio } = install();
    const data = audio().getChannelData();

    for (let i = 0; i < data.length; i++) {
      expect(Math.abs(data[i] - 0.5)).toBeLessThan(1e-6);
    }
  });
});

describe("machine shape", () => {
  it("reports ordinary values instead of this machine's unusual ones", () => {
    const { navigator } = install();
    const nav = navigator();

    expect(nav.hardwareConcurrency).toBe(8);
    expect((nav as unknown as { deviceMemory: number }).deviceMemory).toBe(8);
  });

  it("reports the truth when the setting is off", () => {
    const { navigator } = install(false);

    expect(navigator().hardwareConcurrency).toBe(32);
  });
});
