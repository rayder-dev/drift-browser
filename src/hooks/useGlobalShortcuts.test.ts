import { describe, expect, it, vi } from "vitest";
import {
  BrowserShortcut,
  ShortcutHandlers,
  dispatchShortcut,
  shortcutForEvent,
} from "./useGlobalShortcuts";

function press(
  key: string,
  mods: { ctrl?: boolean; shift?: boolean; meta?: boolean; alt?: boolean } = {},
) {
  return shortcutForEvent({
    key,
    ctrlKey: mods.ctrl ?? true,
    shiftKey: mods.shift ?? false,
    metaKey: mods.meta ?? false,
    altKey: mods.alt ?? false,
  });
}

describe("shortcutForEvent", () => {
  // On the Russian layout `e.key` is the Cyrillic character the key types;
  // the physical key is what identifies the shortcut there.
  it("matches by physical key on a non-Latin layout", () => {
    const ru = (key: string, code: string, shift = false) =>
      shortcutForEvent({ key, code, ctrlKey: true, shiftKey: shift, metaKey: false, altKey: false });
    expect(ru("е", "KeyT")).toBe("new-tab");
    expect(ru("ц", "KeyW")).toBe("close-tab");
    expect(ru("д", "KeyL")).toBe("focus-address-bar");
    expect(ru("Е", "KeyT", true)).toBe("reopen-closed-tab");
    expect(ru("к", "KeyR")).toBe("reload");
  });

  it("maps Alt+Left/Right to back and forward", () => {
    const alt = (key: string) =>
      shortcutForEvent({ key, ctrlKey: false, shiftKey: false, metaKey: false, altKey: true });
    expect(alt("ArrowLeft")).toBe("go-back");
    expect(alt("ArrowRight")).toBe("go-forward");
  });

  it("keeps the printed letter on a Latin layout", () => {
    // AZERTY: the key labelled "a" sits where QWERTY has "q".
    expect(shortcutForEvent({ key: "a", code: "KeyQ", ctrlKey: true, shiftKey: false, metaKey: false })).toBeNull();
    expect(shortcutForEvent({ key: "w", code: "KeyZ", ctrlKey: true, shiftKey: false, metaKey: false })).toBe("close-tab");
  });

  it("ignores keys pressed without a modifier", () => {
    expect(press("t", { ctrl: false })).toBeNull();
    expect(press("w", { ctrl: false })).toBeNull();
  });

  it("accepts Cmd as well as Ctrl", () => {
    expect(press("t", { ctrl: false, meta: true })).toBe("new-tab");
  });

  // Windows delivers AltGr as Ctrl+Alt, so on layouts that type ordinary
  // characters with it (Polish ł = AltGr+L, Croatian ] = AltGr+P) these
  // arrive looking exactly like browser shortcuts. None of this app's
  // combos use Alt, so Alt held means the keystroke belongs to the page.
  it("ignores AltGr combos so non-US layouts can type", () => {
    expect(press("ł", { alt: true })).toBeNull();
    expect(press("l", { alt: true })).toBeNull();
    expect(press("p", { alt: true })).toBeNull();
    expect(press("d", { alt: true })).toBeNull();
    expect(press("t", { alt: true })).toBeNull();
  });

  it("still matches the same keys without Alt", () => {
    expect(press("l")).toBe("focus-address-bar");
    expect(press("p")).toBe("print");
  });

  it("is case-insensitive, so Caps Lock doesn't break shortcuts", () => {
    expect(press("T")).toBe("new-tab");
    expect(press("W")).toBe("close-tab");
  });

  /** The core gap the audit found: none of these existed at either layer. */
  it.each([
    ["t", "new-tab"],
    ["w", "close-tab"],
    ["l", "focus-address-bar"],
    ["d", "bookmark-page"],
    ["Tab", "next-tab"],
  ] as const)("maps Ctrl+%s to %s", (key, expected) => {
    expect(press(key)).toBe(expected);
  });

  it("maps Ctrl+1..8 to that tab position", () => {
    for (let n = 1; n <= 8; n++) {
      expect(press(String(n))).toBe(`select-tab-${n}`);
    }
  });

  it("maps Ctrl+9 to the last tab, not the ninth", () => {
    expect(press("9")).toBe("select-tab-last");
  });

  it("keeps the pre-existing shortcuts working", () => {
    expect(press("f")).toBe("find");
    expect(press("p")).toBe("print");
    expect(press("k")).toBe("command-palette");
    expect(press("0")).toBe("zoom-reset");
    expect(press("=")).toBe("zoom-in");
    expect(press("+")).toBe("zoom-in");
    expect(press("-")).toBe("zoom-out");
  });

  /** Ctrl+T must not shadow Ctrl+Shift+T — the reason Shift is looked up in
   * its own table rather than checked after the fact. */
  it("does not let Ctrl+T shadow Ctrl+Shift+T", () => {
    expect(press("t")).toBe("new-tab");
    expect(press("t", { shift: true })).toBe("reopen-closed-tab");
  });

  it("maps Ctrl+Shift+Tab to the previous tab", () => {
    expect(press("Tab", { shift: true })).toBe("prev-tab");
    expect(press("Tab")).toBe("next-tab");
  });

  it("keeps the other Ctrl+Shift combos", () => {
    expect(press("s", { shift: true })).toBe("toggle-split");
    expect(press("e", { shift: true })).toBe("toggle-reader");
    expect(press("r", { shift: true })).toBe("hard-reload");
  });

  it("returns null for a Shift combo that is not bound", () => {
    expect(press("f", { shift: true })).toBeNull();
    expect(press("q", { shift: true })).toBeNull();
  });

  it("opens windows and the browser's own pages as Chrome does", () => {
    expect(press("n")).toBe("new-window");
    expect(press("n", { shift: true })).toBe("new-incognito-window");
    expect(press("h")).toBe("history");
    expect(press("j")).toBe("downloads");
    expect(press("o", { shift: true })).toBe("bookmarks-manager");
    expect(press("s")).toBe("save-page");
  });

  it("reloads past the cache on Ctrl+F5 and Shift+F5, and plainly on F5", () => {
    expect(shortcutForEvent({ key: "F5", ctrlKey: false, metaKey: false, shiftKey: false })).toBe("reload");
    expect(shortcutForEvent({ key: "F5", ctrlKey: true, metaKey: false, shiftKey: false })).toBe("hard-reload");
    expect(shortcutForEvent({ key: "F5", ctrlKey: false, metaKey: false, shiftKey: true })).toBe("hard-reload");
  });

  it("goes to the address bar on F6 and Alt+D", () => {
    expect(shortcutForEvent({ key: "F6", ctrlKey: false, metaKey: false, shiftKey: false })).toBe("focus-address-bar");
    expect(
      shortcutForEvent({ key: "d", code: "KeyD", ctrlKey: false, metaKey: false, shiftKey: false, altKey: true }),
    ).toBe("focus-address-bar");
  });

  it("returns null for unbound keys", () => {
    expect(press("q")).toBeNull();
    expect(press("Escape")).toBeNull();
  });
});

describe("dispatchShortcut", () => {
  it("routes each shortcut to its own handler and no other", () => {
    const cases: [BrowserShortcut, keyof ShortcutHandlers][] = [
      ["find", "onFind"],
      ["print", "onPrint"],
      ["new-tab", "onNewTab"],
      ["close-tab", "onCloseTab"],
      ["next-tab", "onNextTab"],
      ["prev-tab", "onPrevTab"],
      ["focus-address-bar", "onFocusAddressBar"],
      ["bookmark-page", "onBookmarkPage"],
      ["reopen-closed-tab", "onReopenClosedTab"],
      ["zoom-in", "onZoomIn"],
      ["zoom-out", "onZoomOut"],
      ["zoom-reset", "onZoomReset"],
      ["command-palette", "onCommandPalette"],
      ["toggle-split", "onToggleSplit"],
      ["toggle-reader", "onToggleReader"],
    ];

    for (const [shortcut, expectedHandler] of cases) {
      const handlers: ShortcutHandlers = Object.fromEntries(
        cases.map(([, name]) => [name, vi.fn()]),
      );
      dispatchShortcut(shortcut, handlers);
      for (const [, name] of cases) {
        const fn = handlers[name] as ReturnType<typeof vi.fn>;
        if (name === expectedHandler) {
          expect(fn, `${shortcut} should call ${name}`).toHaveBeenCalledTimes(1);
        } else {
          expect(fn, `${shortcut} should not call ${name}`).not.toHaveBeenCalled();
        }
      }
    }
  });

  it("passes a 1-based position for the numbered tab shortcuts", () => {
    const onSelectTab = vi.fn();
    dispatchShortcut("select-tab-1", { onSelectTab });
    expect(onSelectTab).toHaveBeenCalledWith(1);

    onSelectTab.mockClear();
    dispatchShortcut("select-tab-8", { onSelectTab });
    expect(onSelectTab).toHaveBeenCalledWith(8);
  });

  it("passes \"last\" rather than a number for Ctrl+9", () => {
    const onSelectTab = vi.fn();
    dispatchShortcut("select-tab-last", { onSelectTab });
    expect(onSelectTab).toHaveBeenCalledWith("last");
  });

  it("is a no-op when the handler for a shortcut is not provided", () => {
    expect(() => dispatchShortcut("new-tab", {})).not.toThrow();
    expect(() => dispatchShortcut("select-tab-3", {})).not.toThrow();
  });
});
