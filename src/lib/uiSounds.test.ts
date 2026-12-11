import { describe, expect, it } from "vitest";
import { gainForVolume, playSound, setSoundsEnabled, soundForKey, soundsEnabled } from "./uiSounds";

describe("interface sounds", () => {
  it("are off until turned on, and playing one then does nothing without audio", () => {
    expect(soundsEnabled()).toBe(false);
    expect(() => playSound("open")).not.toThrow();
  });

  it("take anything but true as off", () => {
    setSoundsEnabled("yes");
    expect(soundsEnabled()).toBe(false);
    setSoundsEnabled(true);
    expect(soundsEnabled()).toBe(true);
    setSoundsEnabled(false);
  });

  it("are quieter than the slider says at the low end, silent at zero, and never above the ceiling", () => {
    expect(gainForVolume(0)).toBe(0);
    expect(gainForVolume(50)).toBeLessThan(gainForVolume(100) / 2);
    expect(gainForVolume(100)).toBeGreaterThan(gainForVolume(99));
    expect(gainForVolume(250)).toBe(gainForVolume(100));
    expect(gainForVolume(-5)).toBe(0);
  });
});

describe("sounds of typing", () => {
  const key = (k: string, extra: object = {}) => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, ...extra });
  it("tell a letter, the space bar, Enter and Backspace apart", () => {
    expect(soundForKey(key("a"))).toBe("key");
    expect(soundForKey(key(" "))).toBe("space");
    expect(soundForKey(key("Enter"))).toBe("return");
    expect(soundForKey(key("Backspace"))).toBe("back");
  });
  it("stay silent for shortcuts, modifiers on their own, arrows and a composition in progress", () => {
    expect(soundForKey(key("c", { ctrlKey: true }))).toBeNull();
    expect(soundForKey(key("Shift"))).toBeNull();
    expect(soundForKey(key("ArrowLeft"))).toBeNull();
    expect(soundForKey(key("a", { isComposing: true }))).toBeNull();
  });
});
