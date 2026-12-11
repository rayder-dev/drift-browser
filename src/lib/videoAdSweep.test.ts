import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SOURCE = resolve("electron/main/injected/videoAdsSkip.inject.js");

function skipScript(): string {
  return readFileSync(SOURCE, "utf8");
}

let walks = 0;

function install() {
  new Function(skipScript())();
}

beforeEach(() => {
  vi.useFakeTimers();
  walks = 0;
  document.body.innerHTML = "";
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
    expect(walks).toBeGreaterThan(0);
  });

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

    expect(walks).toBeGreaterThan(afterInstall);
  });

  it("stops sweeping once the video is gone", () => {
    const video = addPlayingVideo();
    install();
    vi.advanceTimersByTime(1000);
    expect(walks).toBeGreaterThan(0);

    video.remove();
    vi.advanceTimersByTime(10_000);
    const afterStandDown = walks;

    vi.advanceTimersByTime(30_000);
    expect(walks).toBe(afterStandDown);
  });

  it("picks a video up again from the idle poll", () => {
    install();
    vi.advanceTimersByTime(10_000);
    expect(walks).toBe(0);

    addPlayingVideo();
    vi.advanceTimersByTime(2500);

    expect(walks).toBeGreaterThan(0);
  });
});

function place(el: Element, left: number, top: number, width: number, height: number) {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }),
  });
}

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
