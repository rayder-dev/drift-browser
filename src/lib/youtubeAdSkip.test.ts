/**
 * The YouTube ad handler (`src-tauri/src/adblock/youtube_ads.rs`).
 *
 * Its riskiest part is `__adblockGetSkipCoords`: whatever point it returns,
 * Rust clicks with a real, trusted mouse event. A point that is not really
 * on a clickable skip button lands on the video underneath — which toggles
 * play/pause — so these pin down when it may answer at all. Read out of the
 * Rust source rather than copied, like `videoAdSweep.test.ts`.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function blockScript(): string {
  const rust = readFileSync(resolve("src-tauri/src/adblock/youtube_ads.rs"), "utf8");
  const marker = 'pub const BLOCK_SCRIPT: &str = r#"';
  const start = rust.indexOf(marker);
  const end = rust.indexOf('"#;', start);
  if (start === -1 || end === -1) throw new Error("the YouTube script is not where this expects");
  // jsdom runs on localhost; the script only arms itself on YouTube.
  return rust
    .slice(start + marker.length, end)
    .replace("var host = window.location.hostname;", "var host = 'www.youtube.com';");
}

type Win = Window & { __adblockYtInstalled?: boolean; __adblockGetSkipCoords?: () => unknown };

function place(el: Element, left: number, top: number, width: number, height: number) {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }),
  });
}

let topElement: Element | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = "";
  delete (window as Win).__adblockYtInstalled;
  topElement = null;
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => topElement,
  });
  // The script patches these globals; restore jsdom's between tests.
  Object.defineProperty(window, "ytInitialPlayerResponse", { configurable: true, writable: true, value: undefined });
});

afterEach(() => {
  vi.useRealTimers();
});

function install() {
  new Function(blockScript())();
}

/** A player showing an advert, with a skip button in it. */
function playerWithSkip(): { player: HTMLElement; button: HTMLElement; video: HTMLVideoElement } {
  const player = document.createElement("div");
  player.className = "html5-video-player ad-showing";
  const video = document.createElement("video");
  const button = document.createElement("button");
  button.className = "ytp-skip-ad-button";
  player.append(video, button);
  document.body.appendChild(player);
  place(player, 0, 0, 640, 360);
  return { player, button, video };
}

describe("where the YouTube skip click may land", () => {
  it("answers with the button's centre when it is visible and on top", () => {
    const { button } = playerWithSkip();
    place(button, 500, 300, 100, 40);
    topElement = button;
    install();
    expect((window as Win).__adblockGetSkipCoords?.()).toEqual({ x: 550, y: 320 });
  });

  /** Before its countdown ends the button is in the DOM with no box at all;
   * its "centre" is then a corner of the video. */
  it("refuses while the button has no size", () => {
    const { button } = playerWithSkip();
    place(button, 0, 0, 0, 0);
    topElement = button;
    install();
    expect((window as Win).__adblockGetSkipCoords?.()).toBeNull();
  });

  it("refuses when something else is on top of that point", () => {
    const { button, video } = playerWithSkip();
    place(button, 500, 300, 100, 40);
    topElement = video;
    install();
    expect((window as Win).__adblockGetSkipCoords?.()).toBeNull();
  });

  it("accepts a click that lands on the button's own label", () => {
    const { button } = playerWithSkip();
    const label = document.createElement("span");
    button.appendChild(label);
    place(button, 500, 300, 100, 40);
    topElement = label;
    install();
    expect((window as Win).__adblockGetSkipCoords?.()).toEqual({ x: 550, y: 320 });
  });
});

describe("which video the advert handling touches", () => {
  /** The first `<video>` in the document is often not the player's — the
   * home page and sidebar play previews on hover. */
  it("speeds up the player's own video, not the first one on the page", () => {
    const preview = document.createElement("video");
    document.body.appendChild(preview);
    const { video } = playerWithSkip();
    install();
    vi.advanceTimersByTime(500);
    expect(video.muted).toBe(true);
    expect(preview.muted).toBe(false);
  });
});
