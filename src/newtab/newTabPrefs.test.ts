import { describe, expect, it } from "vitest";
import {
  ART_BACKGROUNDS,
  BACKGROUNDS,
  activeGradient,
  backdropFilter,
  DEFAULT_PREFS,
  GRADIENTS,
  gradientForDay,
  MAX_DIM,
  parsePrefs,
} from "./newTabPrefs";

describe("parsePrefs", () => {
  it("gives the defaults for nothing, junk or a wrong shape", () => {
    expect(parsePrefs(null)).toEqual(DEFAULT_PREFS);
    expect(parsePrefs("not json")).toEqual(DEFAULT_PREFS);
    expect(parsePrefs("[1,2]")).toEqual(DEFAULT_PREFS);
  });

  it("keeps good fields and repairs bad ones one by one", () => {
    const p = parsePrefs(JSON.stringify({ showSearch: false, dim: 500, blur: -3, gradient: "nope", showShortcuts: "yes" }));
    expect(p.showSearch).toBe(false);
    expect(p.dim).toBe(MAX_DIM);
    expect(p.blur).toBe(0);
    expect(p.gradient).toBeNull();
    expect(p.showShortcuts).toBe(true);
  });
});

describe("ready-made backgrounds", () => {
  it("is the same all day and moves on tomorrow", () => {
    const morning = gradientForDay(new Date(2026, 9, 19, 6, 0));
    const night = gradientForDay(new Date(2026, 9, 19, 23, 59));
    const next = gradientForDay(new Date(2026, 9, 20, 6, 0));
    expect(morning.id).toBe(night.id);
    expect(next.id).not.toBe(morning.id);
  });

  it("lets the daily one win over the chosen one, and shows nothing when neither is set", () => {
    const now = new Date(2026, 9, 19);
    expect(activeGradient(DEFAULT_PREFS, now)).toBeNull();
    expect(activeGradient({ ...DEFAULT_PREFS, gradient: GRADIENTS[2].id }, now)?.id).toBe(GRADIENTS[2].id);
    expect(activeGradient({ ...DEFAULT_PREFS, gradient: GRADIENTS[2].id, rotateDaily: true }, now)?.id).toBe(
      gradientForDay(now).id,
    );
  });
});

describe("the list of backgrounds", () => {
  it("has a name and a picture for each, and no id twice", () => {
    const ids = BACKGROUNDS.map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ART_BACKGROUNDS).toHaveLength(10);
    for (const b of BACKGROUNDS) {
      expect(b.label.length).toBeGreaterThan(0);
      expect(b.css.length).toBeGreaterThan(0);
    }
    for (const art of ART_BACKGROUNDS) expect(art.thumb).toContain("url(");
  });

  it("accepts a saved choice of one of Drift's pictures", () => {
    expect(parsePrefs(JSON.stringify({ gradient: "silk" })).gradient).toBe("silk");
  });
});

describe("backdropFilter", () => {
  it("does nothing at zero", () => {
    expect(backdropFilter(0, 0)).toEqual({});
  });

  it("darkens and blurs, and scales up so a blur leaves no bare edge", () => {
    expect(backdropFilter(40, 10)).toEqual({ filter: "blur(10px) brightness(0.6)", transform: "scale(1.05)" });
    expect(backdropFilter(20, 0)).toEqual({ filter: "brightness(0.8)" });
  });
});
