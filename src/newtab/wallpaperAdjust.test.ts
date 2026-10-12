/**
 * The full-window drag surface must not paint over the page.
 *
 * Repositioning the wallpaper covers the whole window with a `<button>` that
 * catches the drag. A button carries a background and a border from the
 * browser's own stylesheet, so unless both are reset that surface is an
 * opaque grey sheet the size of the window — and pressing "Reposition"
 * blanks the page it is supposed to be showing. It shipped that way once.
 *
 * ## Why this reads the stylesheet instead of a rendered page
 *
 * The obvious test — render it and assert the computed background is
 * transparent — passes whether or not the resets are there, because jsdom
 * has no user-agent styles for a button: the thing that actually paints the
 * sheet in a real browser does not exist here, so its absence proves
 * nothing. Asserting the declarations are present is shallower, but it is
 * the part that is true: those lines are load-bearing, and this fails if
 * someone tidies them away.
 */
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

  /** It covers the window, so it has to be above the page's content — and
   * below the controls, or "Done" would be under the layer that swallows
   * every click. */
  it("sits between the page and the buttons that end the reposition", () => {
    const surface = Number(/z-index:\s*(\d+)/.exec(rule("wallpaperAdjust"))![1]);
    const controls = Number(/z-index:\s*(\d+)/.exec(rule("wallpaperControls"))![1]);
    expect(surface).toBeGreaterThan(1); // .page's content sits at 1
    expect(controls).toBeGreaterThan(surface);
  });

  /** The exclusion list on `.page > *` — the rule that would otherwise
   * override this layer's `position: fixed` with `relative` and drop it into
   * the centred flex column, which is how the controls broke before it. */
  it("is excluded from the rule that positions the page's own children", () => {
    const css = readFileSync(resolve("src/newtab/NewTabPage.module.css"), "utf8");
    const selector = /\.page > \*([^{]*)\{/.exec(css)![1];
    expect(selector).toContain(":not(.wallpaperAdjust)");
  });
});
