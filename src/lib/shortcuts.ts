import { N_ } from "../i18n";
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

export const RECORDABLE_KEYS = [..."abcdefghijklmnopqrstuvwxyz0123456789", "tab", "=", "-"];

export function parseCombo(combo: string): { shift: boolean; key: string } | null {
  const shift = combo.startsWith("shift+");
  const key = shift ? combo.slice("shift+".length) : combo;
  if (!key || !RECORDABLE_KEYS.includes(key)) return null;
  return { shift, key };
}

const CODE_KEYS: Record<string, string> = { Equal: "=", Minus: "-", Tab: "tab" };

export function shortcutKey(e: { key: string; code?: string }): string {
  const key = e.key.toLowerCase();
  if (key.length !== 1 || key.charCodeAt(0) < 0x80 || !e.code) return key;
  const letter = /^Key([A-Z])$/.exec(e.code);
  if (letter) return letter[1].toLowerCase();
  const digit = /^Digit([0-9])$/.exec(e.code);
  if (digit) return digit[1];
  return CODE_KEYS[e.code] ?? key;
}

export function comboFromKeyboardEvent(
  e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey"> & { code?: string },
): string | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const key = shortcutKey(e);
  if (!RECORDABLE_KEYS.includes(key)) return null;
  return e.shiftKey ? `shift+${key}` : key;
}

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

export function effectiveCombo(def: ShortcutDef, overrides: Record<string, string>): string {
  return overrides[def.id] ?? def.defaultCombo;
}
