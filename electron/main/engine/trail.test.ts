import { describe, expect, it } from "vitest";
import { Trail } from "./trail";

describe("Trail", () => {
  it("returns to the page a tab came from, and forward again", () => {
    const t = new Trail();
    t.leave("browser://history");
    expect(t.canBack).toBe(true);
    expect(t.stepBack("https://a.example/")).toBe("browser://history");
    expect(t.canBack).toBe(false);
    expect(t.canForward).toBe(true);
    expect(t.stepForward("browser://history")).toBe("https://a.example/");
    expect(t.canBack).toBe(true);
  });

  it("forgets what was ahead when the tab goes somewhere new", () => {
    const t = new Trail();
    t.leave("browser://history");
    t.stepBack("https://a.example/");
    t.leave("browser://history");
    expect(t.canForward).toBe(false);
  });

  it("forgets what was ahead when the page goes on without changing kind, and keeps what was behind", () => {
    const t = new Trail();
    t.leave("https://a.example/");
    t.stepBack("browser://settings");
    t.dropForward();
    expect(t.canForward).toBe(false);
    expect(t.stepForward("https://b.example/")).toBeNull();
    t.leave("https://b.example/");
    t.dropForward();
    expect(t.canBack).toBe(true);
  });

  it("says nothing when there is nowhere to go, and keeps a bounded list", () => {
    const t = new Trail();
    expect(t.stepBack("x")).toBeNull();
    expect(t.stepForward("x")).toBeNull();
    for (let i = 0; i < 80; i++) t.leave(`browser://p${i}`);
    let steps = 0;
    while (t.stepBack("x") !== null) steps++;
    expect(steps).toBe(50);
  });
});
