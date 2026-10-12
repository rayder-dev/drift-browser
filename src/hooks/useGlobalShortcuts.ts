import { useEffect, useRef } from "react";
import { listen } from "../lib/events";
import { effectiveCombo, parseCombo, SHORTCUT_DEFS, shortcutKey } from "../lib/shortcuts";

export type BrowserShortcut =
  | "find"
  | "print"
  | "new-tab"
  | "close-tab"
  | "next-tab"
  | "prev-tab"
  | "focus-address-bar"
  | "bookmark-page"
  | "reopen-closed-tab"
  | "zoom-in"
  | "zoom-out"
  | "zoom-reset"
  | "command-palette"
  | "toggle-split"
  | "toggle-reader"
  | "toggle-insight"
  | "insight-console"
  | "insight-inspect"
  | "hard-reload"
  | "new-window"
  | "new-incognito-window"
  | "history"
  | "downloads"
  | "bookmarks-manager"
  | "tab-search"
  | "save-page"
  | "stop-loading"
  | "task-manager"
  | "reload"
  | "go-back"
  | "go-forward"
  | "select-tab-last"
  | `select-tab-${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8}`;

export interface ShortcutHandlers {
  onFind?: () => void;
  onPrint?: () => void;
  onNewTab?: () => void;
  onCloseTab?: () => void;
  onNextTab?: () => void;
  onPrevTab?: () => void;
  onFocusAddressBar?: () => void;
  onBookmarkPage?: () => void;
  onReopenClosedTab?: () => void;
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  onZoomReset?: () => void;
  onCommandPalette?: () => void;
  onToggleSplit?: () => void;
  onToggleReader?: () => void;
  onToggleInsight?: () => void;
  /** Ctrl+Shift+J: the developer tools, on the Console. */
  onInsightConsole?: () => void;
  /** Ctrl+Shift+C: the developer tools, picking an element on the page. */
  onInsightInspect?: () => void;
  /** Ctrl+F5 / Ctrl+Shift+R / Shift+F5. */
  onHardReload?: () => void;
  onNewWindow?: () => void;
  onNewIncognitoWindow?: () => void;
  onHistory?: () => void;
  onDownloads?: () => void;
  onBookmarksManager?: () => void;
  /** Ctrl+Shift+A: the palette, listing only the open tabs. */
  onTabSearch?: () => void;
  /** Ctrl+S with the browser's interface focused (a page gets it itself). */
  onSavePage?: () => void;
  /** Esc on a page that is still loading. */
  onStopLoading?: () => void;
  /** Shift+Esc. */
  onTaskManager?: () => void;
  onReload?: () => void;
  onBack?: () => void;
  onForward?: () => void;
  /** 1-based tab position; `"last"` for Ctrl+9. */
  onSelectTab?: (position: number | "last") => void;
}

interface ResolvedTables {
  plain: Record<string, BrowserShortcut>;
  shift: Record<string, BrowserShortcut>;
}

/** Builds the two key->shortcut lookup tables `shortcutForEvent` matches
 * against, from `SHORTCUT_DEFS` (src/lib/shortcuts.ts) plus any user
 * overrides, joined by the fixed (non-remappable) tab-jump entries. Must
 * stay in step with the (shift, vk) matching in `shortcuts.rs::build` —
 * same discipline this file's predecessor already required when both
 * tables were still hardcoded here directly. */
function buildTables(overrides: Record<string, string>): ResolvedTables {
  const plain: Record<string, BrowserShortcut> = {};
  const shift: Record<string, BrowserShortcut> = {};
  for (const def of SHORTCUT_DEFS) {
    const parsed = parseCombo(effectiveCombo(def, overrides));
    if (!parsed) continue;
    (parsed.shift ? shift : plain)[parsed.key] = def.id as BrowserShortcut;
  }
  for (let n = 1; n <= 8; n++) plain[String(n)] = `select-tab-${n}` as BrowserShortcut;
  plain["9"] = "select-tab-last";
  // "+" is the shifted keycap most keyboard layouts share with "=", and
  // some environments report it as `e.key` for the zoom-in combo without
  // `shiftKey` reliably reflecting that — kept as an extra plain-table
  // alias for whichever key currently resolves to zoom-in, but only while
  // it's still at its default ("="), so remapping zoom-in away doesn't
  // leave a stale "+" binding behind.
  const zoomIn = SHORTCUT_DEFS.find((d) => d.id === "zoom-in");
  if (zoomIn && effectiveCombo(zoomIn, overrides) === "=") {
    plain["+"] = "zoom-in";
  }
  return { plain, shift };
}

const DEFAULT_TABLES = buildTables({});
const NO_OVERRIDES: Record<string, string> = {};

/** Resolves a keyboard event to the shortcut it triggers, or null. Exported
 * for tests — the mapping is the part worth pinning down, not the listener
 * plumbing around it. `overrides` defaults to none, so existing single-
 * argument callers (including the test suite) see unchanged default
 * behavior. */
export function shortcutForEvent(
  e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey"> & { altKey?: boolean; code?: string },
  overrides: Record<string, string> = NO_OVERRIDES,
): BrowserShortcut | null {
  // F5, with or without Ctrl: the browser's own keys are switched off in
  // this document (`shortcuts::disable_browser_keys`), where they reloaded
  // the browser's interface instead of the page.
  if (e.key === "F5" && !e.altKey) return e.ctrlKey || e.metaKey || e.shiftKey ? "hard-reload" : "reload";
  // F6 and Alt+D: the address bar, as in every Windows browser.
  if (e.key === "F6" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) return "focus-address-bar";
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.code === "KeyD" || e.key.toLowerCase() === "d")) {
    return "focus-address-bar";
  }
  // F12 opens and closes the developer tools, as in every Chromium browser.
  if (e.key === "F12" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) return "toggle-insight";
  // Shift+Esc: the task manager, as in Chrome.
  if (e.key === "Escape" && e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) return "task-manager";
  // Alt+Left / Alt+Right, as in every browser on Windows. A page with focus
  // gets these from WebView2 itself; the browser's own interface (the
  // address bar, the tab strip) had nothing behind them.
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
    if (e.key === "ArrowLeft") return "go-back";
    if (e.key === "ArrowRight") return "go-forward";
  }
  if (!(e.ctrlKey || e.metaKey)) return null;
  // AltGr reaches the browser as Ctrl+Alt, so on layouts that use it to type
  // ordinary characters (Polish ł is AltGr+L, Croatian ] is AltGr+P, …) a
  // plain keystroke would otherwise fire a shortcut. No combo here uses Alt
  // — `comboFromKeyboardEvent` in lib/shortcuts.ts already refuses to record
  // one — so Alt being held always means this isn't a browser shortcut.
  // Mirrors the same check in shortcuts.rs's accelerator hook, which covers
  // the case where a page (not this document) has focus.
  if (e.altKey) return null;
  const key = shortcutKey(e);
  const tables = overrides === NO_OVERRIDES ? DEFAULT_TABLES : buildTables(overrides);
  const table = e.shiftKey ? tables.shift : tables.plain;
  // Ctrl+R reloads unless the person has bound something of their own to it,
  // and Ctrl+Shift+J / Ctrl+Shift+C are the developer tools' Console and
  // element picker, as in Chrome.
  const bound = table[key];
  if (bound) return bound;
  if (key === "r" && !e.shiftKey) return "reload";
  if (key === "j" && e.shiftKey) return "insight-console";
  if (key === "c" && e.shiftKey) return "insight-inspect";
  // Ctrl+S saves the page — fixed rather than remappable, and only ever
  // heard here, in the browser's own interface: a page with focus gets it
  // first, so a site that saves a draft on it keeps doing so.
  if (key === "s" && !e.shiftKey) return "save-page";
  return null;
}

export function dispatchShortcut(shortcut: BrowserShortcut, handlers: ShortcutHandlers) {
  if (shortcut.startsWith("select-tab-")) {
    const which = shortcut.slice("select-tab-".length);
    handlers.onSelectTab?.(which === "last" ? "last" : Number(which));
    return;
  }
  switch (shortcut) {
    case "find":
      handlers.onFind?.();
      break;
    case "print":
      handlers.onPrint?.();
      break;
    case "new-tab":
      handlers.onNewTab?.();
      break;
    case "close-tab":
      handlers.onCloseTab?.();
      break;
    case "next-tab":
      handlers.onNextTab?.();
      break;
    case "prev-tab":
      handlers.onPrevTab?.();
      break;
    case "focus-address-bar":
      handlers.onFocusAddressBar?.();
      break;
    case "bookmark-page":
      handlers.onBookmarkPage?.();
      break;
    case "reopen-closed-tab":
      handlers.onReopenClosedTab?.();
      break;
    case "zoom-in":
      handlers.onZoomIn?.();
      break;
    case "zoom-out":
      handlers.onZoomOut?.();
      break;
    case "zoom-reset":
      handlers.onZoomReset?.();
      break;
    case "command-palette":
      handlers.onCommandPalette?.();
      break;
    case "toggle-split":
      handlers.onToggleSplit?.();
      break;
    case "toggle-reader":
      handlers.onToggleReader?.();
      break;
    case "toggle-insight":
      handlers.onToggleInsight?.();
      break;
    case "insight-console":
      handlers.onInsightConsole?.();
      break;
    case "insight-inspect":
      handlers.onInsightInspect?.();
      break;
    case "hard-reload":
      handlers.onHardReload?.();
      break;
    case "new-window":
      handlers.onNewWindow?.();
      break;
    case "new-incognito-window":
      handlers.onNewIncognitoWindow?.();
      break;
    case "history":
      handlers.onHistory?.();
      break;
    case "downloads":
      handlers.onDownloads?.();
      break;
    case "bookmarks-manager":
      handlers.onBookmarksManager?.();
      break;
    case "tab-search":
      handlers.onTabSearch?.();
      break;
    case "save-page":
      handlers.onSavePage?.();
      break;
    case "stop-loading":
      handlers.onStopLoading?.();
      break;
    case "task-manager":
      handlers.onTaskManager?.();
      break;
    case "reload":
      handlers.onReload?.();
      break;
    case "go-back":
      handlers.onBack?.();
      break;
    case "go-forward":
      handlers.onForward?.();
      break;
  }
}

/** Wires browser-level shortcuts up from two sources: a native
 * `browser-shortcut` event (fired by src-tauri/src/shortcuts.rs when a
 * *content* webview — a separate native surface from this chrome document —
 * has focus, already resolved to an action id server-side using the same
 * `customShortcuts` via its own live `ShortcutMap`) and a plain `keydown`
 * listener here for when the chrome document itself has focus (e.g. the
 * address bar), resolved locally via `shortcutForEvent`. Both funnel into
 * the same handlers, so every shortcut works — and stays remapped
 * consistently — regardless of which webview holds focus.
 *
 * Handlers are read through a ref so that callers passing fresh closures on
 * every render — which they all do — don't tear down and re-register the
 * native event listener each time. */
export function useGlobalShortcuts(
  handlers: ShortcutHandlers,
  customShortcuts: Record<string, string> = NO_OVERRIDES,
) {
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  });

  const customShortcutsRef = useRef(customShortcuts);
  useEffect(() => {
    customShortcutsRef.current = customShortcuts;
  }, [customShortcuts]);

  useEffect(() => {
    const unlisten = listen<{ shortcut: BrowserShortcut; tabId: string }>(
      "browser-shortcut",
      (event) => dispatchShortcut(event.payload.shortcut, handlersRef.current),
    );
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const shortcut = shortcutForEvent(e, customShortcutsRef.current);
      if (!shortcut) return;
      e.preventDefault();
      dispatchShortcut(shortcut, handlersRef.current);
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);
}
