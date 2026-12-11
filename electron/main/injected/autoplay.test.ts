// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const TOKEN = "browser-only";
const source = fs
  .readFileSync(path.join(__dirname, "autoplay.inject.js"), "utf8")
  .replace("__BLOCK__", "true")
  .replace("__CONTROL_TOKEN__", JSON.stringify(TOKEN));

function page() {
  const listeners: Record<string, ((e: { isTrusted: boolean }) => void)[]> = {};
  class HTMLMediaElement {
    muted = false;
    volume = 1;
    setAttribute() {}
    play() {
      return Promise.resolve("played");
    }
  }
  const win: Record<string, unknown> = {};
  const context = vm.createContext({
    window: win,
    document: {
      readyState: "complete",
      documentElement: null,
      querySelectorAll: () => [],
      addEventListener: (type: string, fn: (e: { isTrusted: boolean }) => void) => (listeners[type] ??= []).push(fn),
      removeEventListener: (type: string, fn: unknown) => (listeners[type] = (listeners[type] ?? []).filter((f) => f !== fn)),
    },
    HTMLMediaElement,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    Promise,
    DOMException,
  });
  vm.runInContext(source, context);
  const api = win.__driftAutoplay as { setBlocked(b: boolean, t?: string): void; allow(t?: string): void };
  const play = () => new (context.HTMLMediaElement as typeof HTMLMediaElement)().play();
  const press = (isTrusted: boolean) => (listeners.keydown ?? []).slice().forEach((fn) => fn({ isTrusted }));
  return { api, play, press };
}

describe("autoplay blocking", () => {
  it("the page cannot switch it off itself, the browser can", async () => {
    const p = page();
    p.api.setBlocked(false);
    p.api.allow();
    await expect(p.play()).rejects.toMatchObject({ name: "NotAllowedError" });
    p.api.setBlocked(false, TOKEN);
    await expect(p.play()).resolves.toBe("played");
  });

  it("a key event the page made is not the person's gesture; a real one is", async () => {
    const p = page();
    p.press(false);
    await expect(p.play()).rejects.toMatchObject({ name: "NotAllowedError" });
    p.press(true);
    await expect(p.play()).resolves.toBe("played");
  });
});
