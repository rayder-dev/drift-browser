// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const source = fs.readFileSync(path.join(__dirname, "loadGate.inject.js"), "utf8");

function loadingPage() {
  const played: string[] = [];
  const paused: string[] = [];
  let onLoad: () => void = () => undefined;
  class HTMLMediaElement {
    constructor(readonly name: string) {}
    play() {
      played.push(this.name);
      return Promise.resolve();
    }
    pause() {
      paused.push(this.name);
    }
  }
  const win: Record<string, unknown> = {
    addEventListener: (type: string, fn: () => void) => {
      if (type === "load") onLoad = fn;
    },
  };
  const context = vm.createContext({
    window: win,
    location: { protocol: "https:" },
    document: { readyState: "loading", addEventListener: () => undefined },
    navigator: {},
    HTMLMediaElement,
    Promise,
    DOMException,
    PerformanceObserver: undefined,
    performance,
    setTimeout: () => 0,
  });
  vm.runInContext(source, context);
  const media = (name: string) => new (context.HTMLMediaElement as typeof HTMLMediaElement)(name);
  return { played, paused, media, load: () => onLoad() };
}

describe("load gate", () => {
  it("plays what the page asked to play once it has loaded", async () => {
    const p = loadingPage();
    const video = p.media("video");
    const answer = video.play();
    expect(p.played).toEqual([]);
    p.load();
    await answer;
    expect(p.played).toEqual(["video"]);
  });

  it("a play the page called off with pause() while it waited does not start after the load", async () => {
    const p = loadingPage();
    const video = p.media("preview");
    const answer = video.play();
    video.pause();
    await expect(answer).rejects.toMatchObject({ name: "AbortError" });
    p.load();
    expect(p.played).toEqual([]);
    expect(p.paused).toEqual(["preview"]);
  });
});
