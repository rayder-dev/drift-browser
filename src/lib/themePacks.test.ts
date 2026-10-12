import { describe, expect, it } from "vitest";
import { accentAt, localized, themeForColors } from "./themePacks";
import type { ThemeInfo } from "./tauriApi";

const forest: ThemeInfo = {
  format: 1,
  id: "night-forest",
  name: { en: "Night forest", ru: "Ночной лес" },
  description: { en: "Dark.", ru: "Тёмный." },
  mode: "dark",
  palette: { panel: "#0e1d16", text: "#d9e9de", accent: "#7fd1a0" },
  accentByTime: [],
  motion: [],
  scene: "scene.svg",
  wallpaper: null,
  hasScene: true,
  hasPreview: true,
};

const space: ThemeInfo = {
  ...forest,
  id: "space",
  palette: { panel: "#090c24", text: "#e3e6ff", accent: "#8c9bff" },
  accentByTime: [
    { from: "05:00", to: "09:00", accent: "#ffb27a" },
    { from: "09:00", to: "17:00", accent: "#7fb4ff" },
    { from: "21:00", to: "05:00", accent: "#8c9bff" },
  ],
};

const at = (h: number, m = 0) => new Date(2026, 9, 9, h, m);

describe("themeForColors", () => {
  it("is the theme whose palette the custom colours are, whatever the letter case", () => {
    expect(themeForColors("custom", { ...forest.palette, panel: "#0E1D16" }, [forest, space])?.id).toBe("night-forest");
  });

  it("is nothing for Light, Dark, or a colour changed by hand", () => {
    expect(themeForColors("dark", forest.palette, [forest])).toBeNull();
    expect(themeForColors("light", forest.palette, [forest])).toBeNull();
    expect(themeForColors("custom", { ...forest.palette, accent: "#ff0000" }, [forest])).toBeNull();
    expect(themeForColors("custom", { panel: forest.palette.panel, text: forest.palette.text }, [forest])).toBeNull();
  });

  it("follows a theme through the accents it takes during the day", () => {
    const colors = { panel: space.palette.panel, text: space.palette.text, accent: "#ffb27a" };
    expect(themeForColors("custom", colors, [forest, space])?.id).toBe("space");
  });
});

describe("accentAt", () => {
  it("picks the window the time is in", () => {
    expect(accentAt(space, at(6))).toBe("#ffb27a");
    expect(accentAt(space, at(12))).toBe("#7fb4ff");
  });

  it("reads a window that runs past midnight from both sides of it", () => {
    expect(accentAt(space, at(23, 30))).toBe("#8c9bff");
    expect(accentAt(space, at(3))).toBe("#8c9bff");
  });

  it("is the palette accent between windows and for a theme without any", () => {
    expect(accentAt(space, at(18))).toBe("#8c9bff");
    expect(accentAt(forest, at(12))).toBe("#7fd1a0");
  });

  it("includes the start of a window and excludes its end", () => {
    expect(accentAt(space, at(9))).toBe("#7fb4ff");
    expect(accentAt(space, at(17))).toBe("#8c9bff");
  });
});

describe("localized", () => {
  it("picks the interface's language", () => {
    expect(localized(forest.name, "ru")).toBe("Ночной лес");
    expect(localized(forest.name, "en")).toBe("Night forest");
  });
});
