import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function blockScript(): string {
  return readFileSync(resolve("electron/main/injected/youtubeAdsBlock.inject.js"), "utf8")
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
  Object.defineProperty(window, "ytInitialPlayerResponse", { configurable: true, writable: true, value: undefined });
});

afterEach(() => {
  vi.useRealTimers();
});

function install() {
  new Function(blockScript())();
}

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

class FakeXhr extends EventTarget {
  readyState = 0;
  body = "";
  onreadystatechange: (() => void) | null = null;
  get responseText() {
    return this.body;
  }
  get response() {
    return this.body;
  }
  open(_method: string, _url: string) {
    this.readyState = 1;
    this.body = "";
  }
  send() {}
  answer(body: string) {
    this.body = body;
    this.readyState = 4;
    this.onreadystatechange?.();
    this.dispatchEvent(new Event("readystatechange"));
  }
}

describe("the player data read over XMLHttpRequest", () => {
  const PLAYER = "https://www.youtube.com/youtubei/v1/player";
  const withAds = (id: string) => JSON.stringify({ videoDetails: { videoId: id }, adPlacements: [{}] });

  beforeEach(() => {
    class Xhr extends FakeXhr {}
    Xhr.prototype.open = function (method: string, url: string) {
      FakeXhr.prototype.open.call(this, method, url);
    };
    Xhr.prototype.send = function () {};
    vi.stubGlobal("XMLHttpRequest", Xhr);
    install();
  });
  afterEach(() => vi.unstubAllGlobals());

  const request = () => new XMLHttpRequest() as unknown as FakeXhr;

  it("is already stripped for a handler the page set before send", () => {
    const xhr = request();
    let seen = "";
    xhr.onreadystatechange = () => {
      seen = xhr.responseText;
    };
    xhr.open("GET", PLAYER);
    xhr.send();
    xhr.answer(withAds("one"));
    expect(seen).toContain("one");
    expect(seen).not.toContain("adPlacements");
  });

  it("is the new answer when the same object is used again", () => {
    const xhr = request();
    const read = (url: string, body: string) => {
      xhr.open("GET", url);
      xhr.send();
      xhr.answer(body);
      return xhr.responseText;
    };
    expect(read(PLAYER, withAds("one"))).toContain("one");
    expect(read(PLAYER, withAds("two"))).toContain("two");
    expect(read("https://www.youtube.com/other", "plain")).toBe("plain");
    expect(xhr.response).toBe("plain");
  });
});

describe("which video the advert handling touches", () => {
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
