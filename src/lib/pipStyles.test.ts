/**
 * The Picture-in-Picture window's own stylesheet, checked against the thing
 * it has to survive: the page's player writing inline sizing onto the very
 * element the window is showing.
 *
 * On the moved-element path (see `src-tauri/src/pip.rs`) the `<video>` in the
 * floating window *is* the page's element, and the page's script keeps
 * driving it. When the next video starts, a player like YouTube's writes the
 * size its own page-sized player wants — `width: 1707px; height: 960px` —
 * straight onto the element. An inline declaration outranks an ordinary
 * stylesheet rule, so the picture stopped fitting the window and what showed
 * was a corner of it.
 *
 * The stylesheet is read out of the Rust source, so this tests the CSS that
 * actually ships rather than a copy of it.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SOURCE = resolve("src-tauri/src/pip.rs");

/** The `style.textContent = [ … ].join("")` array from `INSTALL_SCRIPT`. */
function pipStylesheet(): string {
  const rust = readFileSync(SOURCE, "utf8");
  const start = rust.indexOf('style.textContent = [');
  const end = rust.indexOf('].join("");', start);
  if (start === -1 || end === -1) throw new Error("the PiP stylesheet is not where this expects");
  // Only the JS string literals: the Rust-level `//` comments between them
  // are not part of the CSS.
  const pieces = rust.slice(start, end).match(/"((?:[^"\\]|\\.)*)"/g) ?? [];
  return pieces.map((piece) => JSON.parse(piece)).join("");
}

/** The window as the script builds it, with a video the page has sized. */
function stageWithPlayerSizedVideo(inlineStyle: string): HTMLVideoElement {
  const style = document.createElement("style");
  style.textContent = pipStylesheet();
  document.head.append(style);

  const stage = document.createElement("div");
  stage.id = "stage";
  const video = document.createElement("video");
  video.setAttribute("style", inlineStyle);
  stage.append(video);
  document.body.append(stage);
  return video;
}

afterEach(() => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
});

describe("the Picture-in-Picture stylesheet", () => {
  it("fills the window even when the page's player sizes the element itself", () => {
    // What YouTube writes onto the element when the next video starts.
    const video = stageWithPlayerSizedVideo(
      "width: 1707px; height: 960px; left: 0px; top: 0px;",
    );
    const computed = getComputedStyle(video);

    expect(computed.width).toBe("100%");
    expect(computed.height).toBe("100%");
  });

  /** A player that positions the element inside its own container would
   * otherwise slide the picture out of the window. */
  it("ignores positioning the page put on the element", () => {
    const video = stageWithPlayerSizedVideo(
      "position: absolute; left: 320px; top: 180px; transform: scale(1.4); margin: 12px;",
    );
    const computed = getComputedStyle(video);

    expect(computed.position).toBe("static");
    expect(computed.left).toBe("auto");
    expect(computed.top).toBe("auto");
    expect(computed.transform).toBe("none");
  });

  /** Bounds are as capable of cropping the picture as a size is: a
   * `min-width` from a page-sized player is wider than this whole window. */
  it("ignores size bounds the page put on the element", () => {
    const video = stageWithPlayerSizedVideo("min-width: 640px; max-height: 320px;");
    const computed = getComputedStyle(video);

    expect(computed.minWidth).toBe("0px");
    expect(computed.maxHeight).toBe("none");
  });

  /** The picture is fitted, never cropped — a window whose shape doesn't
   * match the video letterboxes instead of cutting the sides off. */
  it("fits the picture rather than filling with it", () => {
    const video = stageWithPlayerSizedVideo("object-fit: cover;");
    expect(getComputedStyle(video).objectFit).toBe("contain");
  });
});

/**
 * These scripts live as Rust string constants, so nothing in the build ever
 * parses them: a stray quote is not a compile error, it is a browser whose
 * Picture-in-Picture quietly stops existing. `new Function` compiles without
 * running, which is exactly the check that is missing.
 */
describe("the Picture-in-Picture scripts", () => {
  const rust = readFileSync(SOURCE, "utf8");
  const names = Array.from(rust.matchAll(/pub const (\w+): &str = r##"/g), (m) => m[1]);

  it("has the scripts this expects to find", () => {
    expect(names).toEqual(["INSTALL_SCRIPT", "SUPPRESS_SCRIPT", "TRIGGER_SCRIPT"]);
  });

  it.each(names)("%s is valid JavaScript", (name) => {
    const start = rust.indexOf(`pub const ${name}: &str = r##"`);
    const from = rust.indexOf('"##;', start);
    const source = rust.slice(start + `pub const ${name}: &str = r##"`.length, from);
    expect(() => new Function(source)).not.toThrow();
  });
});
