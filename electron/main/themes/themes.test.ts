// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isPlainColour } from "../commands/appearance";
import * as images from "../images/images";
import { isPlainFileName } from "../lib/safeName";
import { parseManifest, svgIsSafe, ThemesStore } from "./themes";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "drift-themes-"));
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);

describe("file names", () => {
  it("ordinary names pass, anything that could leave the folder is refused", () => {
    for (const ok of ["content.js", "model.ruen.bin", "icon-32.png", "a", "x".repeat(255)]) expect(isPlainFileName(ok)).toBe(true);
    for (const bad of ["", ".", "..", "../secret", "..\\secret", "sub/dir.js", "/etc/passwd", "C:/Windows", "C:file", "evil\u0000.js", "line\nbreak", "x".repeat(256)]) expect(isPlainFileName(bad)).toBe(false);
  });
});

describe("pictures", () => {
  it("are recognised by their bytes, not their names", () => {
    expect(images.sniffImage(PNG)).toBe("image/png");
    expect(images.sniffImage(JPEG)).toBe("image/jpeg");
    expect(images.sniffImage(Buffer.from("GIF89a....."))).toBe("image/gif");
    expect(images.sniffImage(Buffer.from("RIFF....WEBPVP8 ........"))).toBe("image/webp");
    for (const junk of ['<svg xmlns="http://www.w3.org/2000/svg">', "<!doctype html>", "MZ\x90\x00", ""]) expect(images.sniffImage(Buffer.from(junk))).toBeNull();
  });
  it("are stored, read back as a data URL and removed with their sidecars", () => {
    const d = tmp();
    const src = path.join(d, "picked.png");
    fs.writeFileSync(src, PNG);
    const dest = path.join(d, "profile", "avatar.img");
    images.store(src, dest);
    expect(images.asDataUrl(dest)!.startsWith("data:image/png;base64,")).toBe(true);
    expect(fs.readFileSync(path.join(d, "profile", "avatar.type"), "utf8")).toBe("image/png");
    images.remove(dest);
    expect(fs.existsSync(dest)).toBe(false);
    expect(images.asDataUrl(dest)).toBeNull();
  });
  it("an unpositioned picture is centred, a position survives and is clamped, garbage falls back", () => {
    const d = tmp();
    const img = path.join(d, "wallpaper.img");
    fs.writeFileSync(img, PNG);
    expect(images.focus(img)).toEqual({ x: 50, y: 50 });
    images.setFocus(img, { x: 12.5, y: 80 });
    expect(images.focus(img)).toEqual({ x: 12.5, y: 80 });
    expect(images.stored(img)).toMatchObject({ x: 12.5, y: 80 });
    images.setFocus(img, { x: -40, y: 900 });
    expect(images.focus(img)).toEqual({ x: 0, y: 100 });
    images.setFocus(img, { x: NaN, y: Infinity });
    expect(images.focus(img)).toEqual({ x: 50, y: 50 });
    for (const junk of ["", "  ", "30", "left top", "30 ?"]) {
      fs.writeFileSync(path.join(d, "wallpaper.pos"), junk);
      expect(images.focus(img)).toEqual({ x: 50, y: 50 });
    }
  });
  it("positioning a picture that is not there is an error", () => {
    expect(() => images.setFocus(path.join(tmp(), "none.img"), { x: 1, y: 1 })).toThrow();
  });
  it("cancelling a new picture brings the old one back with its framing; cancelling the first leaves none", () => {
    const d = tmp();
    const oldP = path.join(d, "old.png");
    const newP = path.join(d, "new.jpg");
    fs.writeFileSync(oldP, PNG);
    fs.writeFileSync(newP, JPEG);
    const img = path.join(d, "avatar.img");
    images.store(oldP, img);
    images.setFocus(img, { x: 10, y: 90 });
    images.store(newP, img);
    expect(images.asDataUrl(img)!.startsWith("data:image/jpeg")).toBe(true);
    expect(images.focus(img)).toEqual({ x: 50, y: 50 });
    images.restore(img);
    expect(images.asDataUrl(img)!.startsWith("data:image/png")).toBe(true);
    expect(images.focus(img)).toEqual({ x: 10, y: 90 });
    const fresh = path.join(d, "wallpaper.img");
    images.store(oldP, fresh);
    images.restore(fresh);
    expect(fs.existsSync(fresh)).toBe(false);
  });
  it("removing takes the displaced copy too; a rejected file leaves the stored picture alone", () => {
    const d = tmp();
    const src = path.join(d, "picked.png");
    fs.writeFileSync(src, PNG);
    const img = path.join(d, "avatar.img");
    images.store(src, img);
    images.store(src, img);
    expect(fs.existsSync(path.join(d, "avatar-previous.img"))).toBe(true);
    const junk = path.join(d, "not-really.png");
    fs.writeFileSync(junk, "<!doctype html><script>alert(1)</script>");
    expect(() => images.store(junk, img)).toThrow(/doesn’t look like a picture/);
    expect(images.asDataUrl(img)!.startsWith("data:image/png")).toBe(true);
    images.remove(img);
    expect(fs.existsSync(path.join(d, "avatar-previous.img"))).toBe(false);
  });
  it("something too large to send to a page is refused", () => {
    const d = tmp();
    const big = path.join(d, "huge.png");
    fs.writeFileSync(big, Buffer.concat([PNG, Buffer.alloc(images.MAX_BYTES)]));
    expect(() => images.store(big, path.join(d, "avatar.img"))).toThrow(/limit/);
  });
});

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><style>.a{animation:x 1s}</style><rect class="a" width="10" height="10" fill="#123456"/></svg>';
const manifestJson = (id: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ format: 1, id, name: { en: "Night", ru: "Ночь" }, description: { en: "Dark.", ru: "Тёмная." }, mode: "dark", palette: { panel: "#0e1d16", text: "#d9e9de", accent: "#7fd1a0" }, scene: "scene.svg", ...extra });
const themeFolder = (id: string, svg = SVG, extra: Record<string, unknown> = {}) => {
  const d = tmp();
  fs.writeFileSync(path.join(d, "theme.json"), manifestJson(id, extra));
  fs.writeFileSync(path.join(d, "scene.svg"), svg);
  return d;
};

describe("theme scenes", () => {
  it("a plain animated drawing is safe; script, pages and links out are not", () => {
    expect(svgIsSafe(SVG)).toBe(true);
    for (const bad of [
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div/></foreignObject></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" onload="x()"></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><rect onclick = "x()"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="http://evil.test/a.png"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:url(http://evil.test/x)"/></svg>',
      "<svg xmlns=\"http://www.w3.org/2000/svg\"><style>@import 'x.css';</style></svg>",
      '<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:alert(1)"/></svg>',
      "not an svg at all",
    ]) expect(svgIsSafe(bad), bad).toBe(false);
  });
  it("a word that merely contains 'on' is not a handler", () => {
    expect(svgIsSafe('<svg xmlns="http://www.w3.org/2000/svg"><g class="motion"><text>Station = 5</text></g></svg>')).toBe(true);
  });
});

describe("theme manifests", () => {
  const good = JSON.parse(manifestJson("night-forest"));
  it("are checked field by field", () => {
    expect(parseManifest(good).id).toBe("night-forest");
    for (const patch of [{ id: "../x" }, { mode: "sepia" }, { format: 2 }, { scene: "../scene.svg" }, { palette: { panel: "#0e1d16", text: "#d9e9de", accent: "red" } }, { accentByTime: [{ from: "25:00", to: "05:00", accent: "#ffffff" }] }, { name: { en: "", ru: "x" } }]) {
      expect(() => parseManifest({ ...good, ...patch }), JSON.stringify(patch)).toThrow();
    }
    expect(() => parseManifest("nope")).toThrow();
  });
});

describe("installing themes", () => {
  it("copies a theme in, lists it, serves its scene, removes it", () => {
    const store = new ThemesStore(tmp());
    const m = store.install(themeFolder("night-forest"));
    expect(m.id).toBe("night-forest");
    expect(store.list()).toHaveLength(1);
    expect(store.sceneDataUrl("night-forest")!.startsWith("data:image/svg+xml;base64,")).toBe(true);
    expect(store.previewDataUrl("night-forest")).toBe(store.sceneDataUrl("night-forest"));
    expect(store.remove("night-forest")).toBe(true);
    expect(store.list()).toEqual([]);
  });
  it("a theme with a script in its scene is refused and leaves nothing", () => {
    const store = new ThemesStore(tmp());
    expect(() => store.install(themeFolder("evil", '<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>'))).toThrow(/not a plain picture/);
    expect(store.list()).toEqual([]);
  });
  it("a folder without theme.json is refused", () => {
    expect(() => new ThemesStore(tmp()).install(tmp())).toThrow(/no theme\.json/);
  });
  it("a scene edited after install is not served", () => {
    const profile = tmp();
    const store = new ThemesStore(profile);
    store.install(themeFolder("quiet"));
    fs.writeFileSync(path.join(profile, "themes", "quiet", "scene.svg"), '<svg xmlns="http://www.w3.org/2000/svg" onload="x()"></svg>');
    expect(store.sceneDataUrl("quiet")).toBeNull();
  });
  it("an id cannot leave the themes folder", () => {
    const store = new ThemesStore(tmp());
    expect(store.remove("..")).toBe(false);
    expect(store.remove("../plugins")).toBe(false);
    expect(store.sceneDataUrl("..")).toBeNull();
  });
  it("a reinstall replaces the old copy", () => {
    const store = new ThemesStore(tmp());
    store.install(themeFolder("same"));
    const first = store.sceneDataUrl("same");
    store.install(themeFolder("same", SVG.replace("#123456", "#abcdef")));
    expect(store.list()).toHaveLength(1);
    expect(store.sceneDataUrl("same")).not.toBe(first);
  });
  it("a theme picture that is not a picture is refused", () => {
    const d = themeFolder("pic", SVG, { wallpaper: "bg.png" });
    fs.writeFileSync(path.join(d, "bg.png"), "<html>");
    expect(() => new ThemesStore(tmp()).install(d)).toThrow(/not a PNG/);
    fs.writeFileSync(path.join(d, "bg.png"), PNG);
    const store = new ThemesStore(tmp());
    store.install(d);
    expect(store.previewDataUrl("pic")!.startsWith("data:image/png")).toBe(true);
  });
});

describe("page palette colours", () => {
  it("plain colours pass and nothing that could escape the stylesheet does", () => {
    for (const c of ["#26282e", "rgb(38, 40, 46)", "rgba(0, 0, 0, 0.5)", "color(srgb 0.1 0.2 0.3)"]) expect(isPlainColour(c)).toBe(true);
    for (const c of ["red; } body { display:none", "</style><script>", "url('x')", '"', "", 5]) expect(isPlainColour(c)).toBe(false);
  });
});
