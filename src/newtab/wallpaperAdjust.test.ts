import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

function rule(name: string): string {
  const css = readFileSync(resolve("src/newtab/NewTabPage.module.css"), "utf8");
  const match = new RegExp(`\\.${name}\\s*\\{([^}]*)\\}`).exec(css);
  if (!match) throw new Error(`.${name} is not in NewTabPage.module.css`);
  return match[1];
}

describe("the wallpaper drag surface", () => {
  it("gives up the background and border a button would otherwise paint", () => {
    const declarations = rule("wallpaperAdjust");
    expect(declarations).toMatch(/background:\s*(transparent|none)/);
    expect(declarations).toMatch(/border:\s*none/);
  });

  it("sits between the page and the buttons that end the reposition", () => {
    const surface = Number(/z-index:\s*(\d+)/.exec(rule("wallpaperAdjust"))![1]);
    const controls = Number(/z-index:\s*(\d+)/.exec(rule("wallpaperControls"))![1]);
    expect(surface).toBeGreaterThan(1);
    expect(controls).toBeGreaterThan(surface);
  });

  it("is excluded from the rule that positions the page's own children", () => {
    const css = readFileSync(resolve("src/newtab/NewTabPage.module.css"), "utf8");
    const selector = /\.page > \*([^{]*)\{/.exec(css)![1];
    expect(selector).toContain(":not(.wallpaperAdjust)");
  });
});
