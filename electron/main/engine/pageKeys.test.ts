import { describe, expect, it } from "vitest";
import { ownedKeysFor, pageKeyFor, typingKindFor, type PageInput } from "./pageKeys";

const press = (key: string, mods: Partial<Pick<PageInput, "control" | "meta" | "shift" | "alt">> = {}, code = ""): PageInput => ({
  type: "keyDown",
  key,
  code,
  control: false,
  meta: false,
  shift: false,
  alt: false,
  ...mods,
});

describe("remapped shortcuts", () => {
  const owned = ownedKeysFor({ "new-tab": "g", "toggle-split": "shift+x" });
  it("the new combo is the browser's, the old one goes back to the page", () => {
    expect(pageKeyFor(press("g", { control: true }), owned)?.swallow).toBe(true);
    expect(pageKeyFor(press("t", { control: true }), owned)?.swallow).toBe(false);
    expect(pageKeyFor(press("X", { control: true, shift: true }, "KeyX"), owned)?.swallow).toBe(true);
    expect(pageKeyFor(press("S", { control: true, shift: true }, "KeyS"), owned)?.swallow).toBe(false);
  });
  it("the fixed combos stay the browser's", () => {
    expect(pageKeyFor(press("r", { control: true }), owned)?.swallow).toBe(true);
    expect(pageKeyFor(press("5", { control: true }), owned)?.swallow).toBe(true);
    expect(pageKeyFor(press("J", { control: true, shift: true }, "KeyJ"), owned)?.swallow).toBe(true);
  });
  it("Ctrl+plus follows zoom-in only while it is on =", () => {
    expect(pageKeyFor(press("+", { control: true, shift: true }), ownedKeysFor())?.swallow).toBe(true);
    expect(pageKeyFor(press("+", { control: true, shift: true }), ownedKeysFor({ "zoom-in": "u" }))?.swallow).toBe(false);
  });
});

describe("keys pressed in a page", () => {
  it("the browser's own combos are forwarded and kept from the page", () => {
    for (const input of [press("t", { control: true }), press("Tab", { control: true, shift: true }), press("F12"), press("F5"), press("ArrowLeft", { alt: true }), press("Escape", { shift: true })]) {
      expect(pageKeyFor(input)?.swallow, input.key).toBe(true);
    }
  });
  it("a key only released, or an ordinary one, is left alone", () => {
    expect(pageKeyFor({ ...press("t", { control: true }), type: "keyUp" })).toBeNull();
    expect(pageKeyFor(press("t"))).toBeNull();
    expect(pageKeyFor(press("Escape"))).toBeNull();
  });
  it("the page keeps its editing keys and Ctrl+S", () => {
    for (const k of ["a", "c", "v", "x", "z", "y", "s"]) expect(pageKeyFor(press(k, { control: true })), k).toBeNull();
  });
  it("a non-Latin layout is read by key position", () => {
    expect(pageKeyFor(press("ы", { control: true }, "KeyS"))).toBeNull();
    expect(pageKeyFor(press("ф", { control: true }, "KeyA"))).toBeNull();
    expect(pageKeyFor(press("е", { control: true }, "KeyT"))?.swallow).toBe(true);
    expect(pageKeyFor(press("ц", { control: true }, "KeyW"))?.swallow).toBe(true);
  });
  it("AltGr (Ctrl+Alt) is a character, not a shortcut", () => {
    expect(pageKeyFor(press("l", { control: true, alt: true }))).toBeNull();
  });
  it("a combo the browser does not own by default is forwarded but the page still hears it", () => {
    const hit = pageKeyFor(press("b", { control: true }));
    expect(hit).not.toBeNull();
    expect(hit?.swallow).toBe(false);
  });
});

describe("typingKindFor", () => {
  const input = (key: string, extra: Partial<PageInput> = {}): PageInput => ({ type: "keyDown", key, code: "", control: false, meta: false, shift: false, alt: false, ...extra });
  it("names the kind of typing, never the key", () => {
    expect(typingKindFor(input("a"))).toBe("key");
    expect(typingKindFor(input("Ы"))).toBe("key");
    expect(typingKindFor(input(" "))).toBe("space");
    expect(typingKindFor(input("Enter"))).toBe("return");
    expect(typingKindFor(input("Backspace"))).toBe("back");
  });
  it("is silent for shortcuts, modifiers, arrows and key releases", () => {
    expect(typingKindFor(input("c", { control: true }))).toBeNull();
    expect(typingKindFor(input("Shift"))).toBeNull();
    expect(typingKindFor(input("ArrowLeft"))).toBeNull();
    expect(typingKindFor(input("a", { type: "keyUp" }))).toBeNull();
  });
});
