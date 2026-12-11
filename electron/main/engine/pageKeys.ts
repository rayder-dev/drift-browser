export interface PageKey {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export interface PageInput {
  type: string;
  key: string;
  code: string;
  control: boolean;
  meta: boolean;
  shift: boolean;
  alt: boolean;
  isAutoRepeat?: boolean;
}

const EDITING = new Set(["a", "c", "v", "x", "z", "y"]);

const PAGE_FIRST = new Set(["s"]);

const DEFAULT_COMBOS: Record<string, string> = {
  find: "f", print: "p", "new-tab": "t", "close-tab": "w", "next-tab": "tab", "prev-tab": "shift+tab", "focus-address-bar": "l",
  "bookmark-page": "d", "reopen-closed-tab": "shift+t", "zoom-in": "=", "zoom-out": "-", "zoom-reset": "0", "command-palette": "k",
  "toggle-split": "shift+s", "toggle-reader": "shift+e", "toggle-insight": "shift+i", "hard-reload": "shift+r", "new-window": "n",
  "new-incognito-window": "shift+n", history: "h", downloads: "j", "bookmarks-manager": "shift+o", "tab-search": "shift+a",
};

export interface OwnedKeys {
  plain: ReadonlySet<string>;
  shift: ReadonlySet<string>;
}

export function ownedKeysFor(overrides: Record<string, string> = {}): OwnedKeys {
  const plain = new Set(["r", "1", "2", "3", "4", "5", "6", "7", "8", "9"]);
  const shift = new Set(["j", "c"]);
  for (const [id, fallback] of Object.entries(DEFAULT_COMBOS)) {
    const combo = overrides[id] ?? fallback;
    const withShift = combo.startsWith("shift+");
    (withShift ? shift : plain).add(withShift ? combo.slice("shift+".length) : combo);
  }
  if ((overrides["zoom-in"] ?? "=") === "=") {
    plain.add("+");
    shift.add("+");
  }
  return { plain, shift };
}

const DEFAULT_OWNED = ownedKeysFor();

export type TypingKind = "key" | "space" | "return" | "back";

export function typingKindFor(input: PageInput): TypingKind | null {
  if (input.type !== "keyDown" || input.control || input.meta || input.alt) return null;
  if (input.key === "Enter") return "return";
  if (input.key === "Backspace" || input.key === "Delete") return "back";
  if (input.key === " ") return "space";
  return input.key.length === 1 ? "key" : null;
}

function layoutKey(input: PageInput): string {
  const key = input.key.toLowerCase();
  if (key.length !== 1 || key.charCodeAt(0) < 0x80) return key;
  const letter = /^Key([A-Z])$/.exec(input.code);
  if (letter) return letter[1].toLowerCase();
  const digit = /^Digit([0-9])$/.exec(input.code);
  return digit ? digit[1] : key;
}

export function pageKeyFor(input: PageInput, owned: OwnedKeys = DEFAULT_OWNED): { key: PageKey; swallow: boolean } | null {
  if (input.type !== "keyDown") return null;
  const key = layoutKey(input);
  const out: PageKey = { key: input.key, code: input.code, ctrlKey: input.control, metaKey: input.meta, shiftKey: input.shift, altKey: input.alt };
  const bare = !input.control && !input.meta && !input.alt && !input.shift;
  if (input.key === "F5" && !input.alt) return { key: out, swallow: true };
  if ((input.key === "F6" || input.key === "F12") && bare) return { key: out, swallow: true };
  if (input.key === "Escape" && input.shift && !input.control && !input.meta && !input.alt) return { key: out, swallow: true };
  if (input.alt && !input.control && !input.meta && !input.shift && (key === "arrowleft" || key === "arrowright" || input.code === "KeyD")) {
    return { key: out, swallow: true };
  }
  if (!(input.control || input.meta) || input.alt) return null;
  if (EDITING.has(key) && !input.shift) return null;
  if (PAGE_FIRST.has(key) && !input.shift) return null;
  return { key: out, swallow: (input.shift ? owned.shift : owned.plain).has(key) };
}
