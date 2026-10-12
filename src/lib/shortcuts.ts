import { N_ } from "../i18n";
// Canonical metadata for the remappable browser shortcuts — the source
// both useGlobalShortcuts.ts's resolved lookup tables and the Settings
// editor/reference section are built from. Ctrl+1..9 (jump to tab N/last)
// and the numpad +/- zoom aliases aren't here: they're a systematic block
// handled separately in both useGlobalShortcuts.ts and shortcuts.rs, not
// individually remappable.
//
// Combo string format: "<key>" or "shift+<key>" — Ctrl is always implied
// and can't be removed; `<key>` is one of a-z, 0-9, "tab", "=", "-".
// Must stay in sync with DEFAULT_SHORTCUTS in src-tauri/src/shortcuts.rs —
// same discipline this file's predecessor already required between
// useGlobalShortcuts.ts and shortcuts.rs before either was data-driven.
export interface ShortcutDef {
  id: string;
  label: string;
  defaultCombo: string;
}

export const SHORTCUT_DEFS: ShortcutDef[] = [
  { id: "find", label: N_("Find in page"), defaultCombo: "f" },
  { id: "print", label: N_("Print"), defaultCombo: "p" },
  { id: "new-tab", label: N_("New tab"), defaultCombo: "t" },
  { id: "close-tab", label: N_("Close tab"), defaultCombo: "w" },
  { id: "next-tab", label: N_("Next tab"), defaultCombo: "tab" },
  { id: "prev-tab", label: N_("Previous tab"), defaultCombo: "shift+tab" },
  { id: "focus-address-bar", label: N_("Focus address bar"), defaultCombo: "l" },
  { id: "bookmark-page", label: N_("Bookmark this page"), defaultCombo: "d" },
  { id: "reopen-closed-tab", label: N_("Reopen closed tab"), defaultCombo: "shift+t" },
  { id: "zoom-in", label: N_("Zoom in"), defaultCombo: "=" },
  { id: "zoom-out", label: N_("Zoom out"), defaultCombo: "-" },
  { id: "zoom-reset", label: N_("Reset zoom"), defaultCombo: "0" },
  { id: "command-palette", label: N_("Command palette"), defaultCombo: "k" },
  { id: "toggle-split", label: N_("Toggle split view"), defaultCombo: "shift+s" },
  { id: "toggle-reader", label: N_("Toggle reading mode"), defaultCombo: "shift+e" },
  { id: "toggle-insight", label: N_("Developer tools"), defaultCombo: "shift+i" },
  { id: "hard-reload", label: N_("Reload without cache"), defaultCombo: "shift+r" },
  { id: "new-window", label: N_("New window"), defaultCombo: "n" },
  { id: "new-incognito-window", label: N_("New incognito window"), defaultCombo: "shift+n" },
  { id: "history", label: N_("History"), defaultCombo: "h" },
  { id: "downloads", label: N_("Downloads"), defaultCombo: "j" },
  { id: "bookmarks-manager", label: N_("Bookmark manager"), defaultCombo: "shift+o" },
  { id: "tab-search", label: N_("Search tabs"), defaultCombo: "shift+a" },
];

/** Keys the recorder will accept for a new combo — every key any default
 * combo already uses, plus the rest of the alphabet/digits for picking
 * something new. Digits are included even though 1-9 are reserved for the
 * fixed tab-jump shortcuts — `isReservedCombo` below is what actually keeps
 * the recorder from letting you bind onto those. */
export const RECORDABLE_KEYS = [..."abcdefghijklmnopqrstuvwxyz0123456789", "tab", "=", "-"];

export function parseCombo(combo: string): { shift: boolean; key: string } | null {
  const shift = combo.startsWith("shift+");
  const key = shift ? combo.slice("shift+".length) : combo;
  if (!key || !RECORDABLE_KEYS.includes(key)) return null;
  return { shift, key };
}

// Physical keys for the punctuation the combos use, by `KeyboardEvent.code`.
const CODE_KEYS: Record<string, string> = { Equal: "=", Minus: "-", Tab: "tab" };

/** The key a shortcut should be matched on, lower-cased.
 *
 * Normally `e.key`, so a Latin layout other than QWERTY (AZERTY, Dvorak)
 * keeps the letters printed on its keys, as every browser does. But on a
 * non-Latin layout `e.key` is the character that layout types — Ctrl+T on
 * the Russian layout arrives as "е", Ctrl+W as "ц" — and no combo matched
 * at all while the browser's own interface had focus. There the physical
 * key (`e.code`) stands in, which is also what the native hook in
 * shortcuts.rs matches on for a page that has focus. */
export function shortcutKey(e: { key: string; code?: string }): string {
  const key = e.key.toLowerCase();
  if (key.length !== 1 || key.charCodeAt(0) < 0x80 || !e.code) return key;
  const letter = /^Key([A-Z])$/.exec(e.code);
  if (letter) return letter[1].toLowerCase();
  const digit = /^Digit([0-9])$/.exec(e.code);
  if (digit) return digit[1];
  return CODE_KEYS[e.code] ?? key;
}

/** The combo a `keydown` event represents, or null if it isn't a
 * recordable Ctrl(+Shift)+key combo at all (wrong modifiers, or a key
 * outside `RECORDABLE_KEYS`). Requires Ctrl/Cmd; rejects Alt, since neither
 * side of this app's matching supports it. */
export function comboFromKeyboardEvent(
  e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey"> & { code?: string },
): string | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const key = shortcutKey(e);
  if (!RECORDABLE_KEYS.includes(key)) return null;
  return e.shiftKey ? `shift+${key}` : key;
}

/** Ctrl+1..9 (jump to tab N / last tab) are fixed, not remappable — the
 * recorder rejects picking a bare digit 1-9 as a *new* combo for a
 * different action so it can't silently shadow tab-switching. */
export function isReservedCombo(combo: string): boolean {
  return /^[1-9]$/.test(combo);
}

const DISPLAY_KEY_NAMES: Record<string, string> = {
  tab: "Tab",
  "=": "=",
  "-": "-",
};

export function formatComboForDisplay(combo: string): string {
  const parsed = parseCombo(combo);
  if (!parsed) return combo;
  const keyLabel = DISPLAY_KEY_NAMES[parsed.key] ?? parsed.key.toUpperCase();
  return `Ctrl+${parsed.shift ? "Shift+" : ""}${keyLabel}`;
}

/** Resolves every def's *effective* combo (override, or its default) —
 * shared by the Settings editor (to render current values) and
 * useGlobalShortcuts.ts (to build its lookup tables). */
export function effectiveCombo(def: ShortcutDef, overrides: Record<string, string>): string {
  return overrides[def.id] ?? def.defaultCombo;
}
