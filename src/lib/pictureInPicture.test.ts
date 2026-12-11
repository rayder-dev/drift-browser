import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const script = (name: string) => readFileSync(resolve(`electron/main/injected/${name}`), "utf8");

const float = (el: Element | null) => Object.defineProperty(document, "pictureInPictureElement", { configurable: true, value: el });

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = "";
  float(null);
});
afterEach(() => vi.useRealTimers());

describe("a tab with a floating video", () => {
  it("says so when the video floats and when it comes back", () => {
    const invoke = vi.fn(() => Promise.resolve());
    Object.assign(window, { __DRIFT__: { core: { invoke } } });
    new Function(script("suspension.inject.js"))();
    const video = document.createElement("video");
    document.body.appendChild(video);

    float(video);
    video.dispatchEvent(new Event("enterpictureinpicture", { bubbles: true }));
    expect(invoke).toHaveBeenLastCalledWith("plugin:page-bridge|report_tab_audio", expect.objectContaining({ floating: true }));

    float(null);
    video.dispatchEvent(new Event("leavepictureinpicture", { bubbles: true }));
    expect(invoke).toHaveBeenLastCalledWith("plugin:page-bridge|report_tab_audio", expect.objectContaining({ floating: false }));
  });

  it("stays paused when paused from the floating window on YouTube", async () => {
    Object.assign(window, { __adblockYtInstalled: undefined });
    Object.defineProperty(window, "ytInitialPlayerResponse", { configurable: true, writable: true, value: undefined });
    document.body.innerHTML = '<div id="movie_player" class="html5-video-player"><video></video></div>';
    const video = document.querySelector("video")!;
    const play = vi.fn(() => Promise.resolve());
    Object.defineProperty(video, "play", { configurable: true, value: play });
    Object.defineProperty(video, "paused", { configurable: true, value: true });
    new Function(script("youtubeAdsBlock.inject.js").replace("var host = window.location.hostname;", "var host = 'www.youtube.com';"))();

    document.body.appendChild(document.createElement("ytd-enforcement-message-view-model"));
    await Promise.resolve();
    vi.advanceTimersByTime(100);
    expect(play).toHaveBeenCalled();
    play.mockClear();

    float(video);
    video.dispatchEvent(new Event("pause"));
    vi.advanceTimersByTime(100);
    expect(play).not.toHaveBeenCalled();
  });
});
