/**
 * When the in-player ad skipper is allowed to do its expensive pass.
 *
 * The script (`src-tauri/src/adblock/video_ads.rs`) is injected into every
 * frame of every tab, and its sweep is not cheap: it walks the document's
 * text nodes through a TreeWalker and enumerates every element looking for
 * shadow roots. It used to do that 2.5 times a second forever, on pages
 * with no video in them at all.
 *
 * What is pinned down here is the gate that fixed it — no sweeping on a
 * page with nothing to sweep, an immediate sweep the moment a video starts
 * playing, and a stand-down once the video is gone. The script's whole body
 * is wrapped in a `try`, so a mistake inside it would show up as silence;
 * every case below therefore asserts a positive as well as an absence.
 *
 * Read out of the Rust source rather than copied, so what is tested is what
 * ships — the same arrangement `tabThrottle.test.ts` uses.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SOURCE = resolve("src-tauri/src/adblock/video_ads.rs");

function skipScript(): string {
  const rust = readFileSync(SOURCE, "utf8");
  const marker = 'pub const SKIP_SCRIPT: &str = r##"';
  const start = rust.indexOf(marker);
  const end = rust.indexOf('"##;', start);
  if (start === -1 || end === -1) throw new Error("the ad-skip script is not where this expects");
  return rust.slice(start + marker.length, end);
}

/** How many times the expensive pass has run.
 *
 * Counted at `createTreeWalker(root, SHOW_TEXT)` — the text scan that reads
 * a player's ad label, which is the costly half of a sweep and the only
 * thing in the script that walks text nodes. The filter matters: jsdom's own
 * `querySelectorAll` builds element walkers internally, so counting every
 * walker would count the cheap check this test exists to allow. */
let walks = 0;

function install() {
  new Function(skipScript())();
}

beforeEach(() => {
  vi.useFakeTimers();
  walks = 0;
  document.body.innerHTML = "";
  // A fresh document flag per test — the script installs once per document
  // and returns early afterwards.
  delete (window as unknown as Record<string, unknown>).__driftVideoAds;
  const realWalker = document.createTreeWalker.bind(document);
  vi.spyOn(document, "createTreeWalker").mockImplementation(((...args: unknown[]) => {
    if (args[1] === NodeFilter.SHOW_TEXT) walks += 1;
    return realWalker(...(args as Parameters<typeof document.createTreeWalker>));
  }) as typeof document.createTreeWalker);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A `<video>` the sweep will treat as playing. */
function addPlayingVideo(): HTMLVideoElement {
  const video = document.createElement("video");
  document.body.appendChild(video);
  Object.defineProperty(video, "paused", { value: false, configurable: true });
  Object.defineProperty(video, "readyState", { value: 4, configurable: true });
  return video;
}

describe("the in-player ad skipper", () => {
  it("does not sweep a page with no video in it", () => {
    install();
    vi.advanceTimersByTime(10_000);
    expect(walks).toBe(0);
  });

  it("sweeps a page that already has a video when it installs", () => {
    addPlayingVideo();
    install();
    // Without waiting: the first sweep happens as the loop starts.
    expect(walks).toBeGreaterThan(0);
  });

  /** A pre-roll's first moments are the whole point — waiting out a poll
   * interval before looking is a second of advert nobody needed to see. */
  it("starts sweeping the instant a video begins playing", () => {
    install();
    expect(walks).toBe(0);

    const video = addPlayingVideo();
    video.dispatchEvent(new Event("play"));

    expect(walks).toBeGreaterThan(0);
  });

  it("keeps sweeping while the video is there", () => {
    addPlayingVideo();
    install();
    const afterInstall = walks;

    vi.advanceTimersByTime(2000);

    // Roughly one per 400ms; the exact count is the script's business.
    expect(walks).toBeGreaterThan(afterInstall);
  });

  /** The stand-down: a page whose video has gone stops paying for the
   * sweep, rather than polling the rest of the document's life. */
  it("stops sweeping once the video is gone", () => {
    const video = addPlayingVideo();
    install();
    vi.advanceTimersByTime(1000);
    expect(walks).toBeGreaterThan(0);

    video.remove();
    // Long enough for the fast loop to notice and stand down.
    vi.advanceTimersByTime(10_000);
    const afterStandDown = walks;

    vi.advanceTimersByTime(30_000);
    expect(walks).toBe(afterStandDown);
  });

  /** …and picks it up again on its own, for the video that appears without
   * ever firing an event this document can hear. */
  it("picks a video up again from the idle poll", () => {
    install();
    vi.advanceTimersByTime(10_000);
    expect(walks).toBe(0);

    addPlayingVideo();
    vi.advanceTimersByTime(2500);

    expect(walks).toBeGreaterThan(0);
  });
});

/** Gives an element a layout box, which jsdom does not compute. */
function place(el: Element, left: number, top: number, width: number, height: number) {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }),
  });
}

/** A playing `<video>` with a real box and writable playback state. */
function addFilm(duration: number): HTMLVideoElement {
  const video = addPlayingVideo();
  place(video, 0, 0, 640, 360);
  Object.defineProperty(video, "duration", { value: duration, configurable: true });
  let time = 10;
  let rate = 1;
  Object.defineProperty(video, "currentTime", { get: () => time, set: (v) => (time = v), configurable: true });
  Object.defineProperty(video, "playbackRate", { get: () => rate, set: (v) => (rate = v), configurable: true });
  video.muted = false;
  return video;
}

function addLabel(text: string, left: number, top: number): HTMLElement {
  const label = document.createElement("span");
  label.textContent = text;
  place(label, left, top, 60, 20);
  document.body.appendChild(label);
  return label;
}

/** The word "Реклама" on its own is everywhere that isn't a video advert —
 * YouTube tags every sponsored card in the feed and the sidebar with it,
 * news sites caption their banner slots with it. Treating any such label
 * anywhere in the document as "an advert is playing" sped every playing
 * video to 16x, muted it, and wound anything under four minutes to its
 * end: music videos on YouTube jumped straight to the next one. */
describe("what counts as an advert label", () => {
  it("leaves a video alone when the only ad label is elsewhere on the page", () => {
    const film = addFilm(200);
    addLabel("Реклама", 900, 400);
    install();
    vi.advanceTimersByTime(3_000);
    expect(film.playbackRate).toBe(1);
    expect(film.currentTime).toBe(10);
    expect(film.muted).toBe(false);
  });

  it("still treats a label sitting on the video as an advert", () => {
    const ad = addFilm(30);
    addLabel("Реклама", 20, 20);
    install();
    vi.advanceTimersByTime(3_000);
    expect(ad.playbackRate).toBe(16);
    expect(ad.muted).toBe(true);
  });
});
