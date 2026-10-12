import { describe, expect, it } from "vitest";
import { isNightHour, matchPreset, migrateSelection, parseCustomColors, swatchColorFor, THEME_PRESETS } from "./theme";

describe("migrateSelection", () => {
  it("passes through a theme that still exists", () => {
    expect(migrateSelection("light")).toBe("light");
    expect(migrateSelection("dark")).toBe("dark");
    expect(migrateSelection("custom")).toBe("custom");
  });

  it("moves every removed light-family palette (and auto) to light", () => {
    for (const id of ["mist", "lilac", "dune", "moss", "rose", "contrast", "auto"]) {
      expect(migrateSelection(id)).toBe("light");
    }
  });

  it("moves every removed dark-family palette to dark", () => {
    for (const id of [
      "nord",
      "amoled",
      "graphite",
      "contrast-dark",
      "terminal",
      "synthwave",
      "blueprint",
      "bloodmoon",
    ]) {
      expect(migrateSelection(id)).toBe("dark");
    }
  });

  it("rejects a value that was never a theme at all", () => {
    expect(migrateSelection("not-a-theme")).toBeNull();
    expect(migrateSelection("")).toBeNull();
  });

  it("treats null the same as a missing preference", () => {
    expect(migrateSelection(null)).toBeNull();
  });
});

describe("parseCustomColors", () => {
  it("accepts a well-formed pair", () => {
    expect(parseCustomColors('{"panel":"#26282e","text":"#ecedef"}')).toEqual({
      panel: "#26282e",
      text: "#ecedef",
    });
  });

  it("rejects malformed JSON rather than throwing", () => {
    expect(parseCustomColors("{not json")).toBeNull();
  });

  it("rejects a value missing a field", () => {
    expect(parseCustomColors('{"panel":"#26282e"}')).toBeNull();
  });

  it("rejects a value that isn't a real 6-digit hex color", () => {
    expect(parseCustomColors('{"panel":"red","text":"#ecedef"}')).toBeNull();
    expect(parseCustomColors('{"panel":"#fff","text":"#ecedef"}')).toBeNull();
    expect(
      parseCustomColors('{"panel":"javascript:alert(1)","text":"#ecedef"}'),
    ).toBeNull();
  });

  it("treats null the same as nothing stored", () => {
    expect(parseCustomColors(null)).toBeNull();
  });
});

describe("isNightHour", () => {
  it("is true from 21:00 through 04:59", () => {
    for (const hour of [21, 22, 23, 0, 1, 4]) {
      expect(isNightHour(hour)).toBe(true);
    }
  });

  it("is false from 05:00 through 20:59", () => {
    for (const hour of [5, 8, 12, 18, 20]) {
      expect(isNightHour(hour)).toBe(false);
    }
  });
});

describe("swatchColorFor", () => {
  it("shows the fixed accent for light and dark", () => {
    expect(swatchColorFor("light", { panel: "#000000", text: "#ffffff" })).toBe("#3454D1");
    expect(swatchColorFor("dark", { panel: "#000000", text: "#ffffff" })).toBe("#6C87F5");
  });

  it("shows the live panel color for custom, not a fixed accent", () => {
    expect(swatchColorFor("custom", { panel: "#ab12cd", text: "#ffffff" })).toBe("#ab12cd");
  });
});

describe("theme presets", () => {
  it("keeps a valid accent and drops a malformed one", () => {
    expect(parseCustomColors('{"panel":"#2e3440","text":"#e5e9f0","accent":"#88c0d0"}')).toEqual({
      panel: "#2e3440",
      text: "#e5e9f0",
      accent: "#88c0d0",
    });
    expect(parseCustomColors('{"panel":"#2e3440","text":"#e5e9f0","accent":"red"}')).toEqual({
      panel: "#2e3440",
      text: "#e5e9f0",
    });
  });

  it("recognises a preset by its colours, ignoring case", () => {
    const ocean = THEME_PRESETS.find((p) => p.id === "ocean")!;
    expect(matchPreset({ ...ocean.colors, panel: ocean.colors.panel.toUpperCase() })?.id).toBe("ocean");
    expect(matchPreset({ panel: "#15202b", text: "#d8e3ee" })).toBeNull();
  });

  it("shows the accent as the custom swatch when there is one", () => {
    expect(swatchColorFor("custom", { panel: "#111111", text: "#eeeeee", accent: "#88c0d0" })).toBe("#88c0d0");
  });

  it("gives every preset three well-formed, distinct colours", () => {
    for (const p of THEME_PRESETS) {
      for (const c of Object.values(p.colors)) expect(c).toMatch(/^#[0-9a-f]{6}$/);
      expect(new Set(Object.values(p.colors)).size).toBe(3);
    }
  });
});
