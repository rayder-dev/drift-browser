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
  onInsightConsole?: () => void;
  onInsightInspect?: () => void;
  onHardReload?: () => void;
  onNewWindow?: () => void;
  onNewIncognitoWindow?: () => void;
  onHistory?: () => void;
  onDownloads?: () => void;
  onBookmarksManager?: () => void;
  onTabSearch?: () => void;
  onSavePage?: () => void;
  onStopLoading?: () => void;
  onTaskManager?: () => void;
  onReload?: () => void;
  onBack?: () => void;
  onForward?: () => void;
  onSelectTab?: (position: number | "last") => void;
}

interface ResolvedTables {
  plain: Record<string, BrowserShortcut>;
  shift: Record<string, BrowserShortcut>;
}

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
  const zoomIn = SHORTCUT_DEFS.find((d) => d.id === "zoom-in");
  if (zoomIn && effectiveCombo(zoomIn, overrides) === "=") {
    plain["+"] = "zoom-in";
    shift["+"] = "zoom-in";
  }
  return { plain, shift };
}

const DEFAULT_TABLES = buildTables({});
const NO_OVERRIDES: Record<string, string> = {};

export function shortcutForEvent(
  e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey"> & { altKey?: boolean; code?: string },
  overrides: Record<string, string> = NO_OVERRIDES,
): BrowserShortcut | null {
  if (e.key === "F5" && !e.altKey) return e.ctrlKey || e.metaKey || e.shiftKey ? "hard-reload" : "reload";
  if (e.key === "F6" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) return "focus-address-bar";
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.code === "KeyD" || e.key.toLowerCase() === "d")) {
    return "focus-address-bar";
  }
  if (e.key === "F12" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) return "toggle-insight";
  if (e.key === "Escape" && e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) return "task-manager";
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
    if (e.key === "ArrowLeft") return "go-back";
    if (e.key === "ArrowRight") return "go-forward";
  }
  if (!(e.ctrlKey || e.metaKey)) return null;
  if (e.altKey) return null;
  const key = shortcutKey(e);
  const tables = overrides === NO_OVERRIDES ? DEFAULT_TABLES : buildTables(overrides);
  const table = e.shiftKey ? tables.shift : tables.plain;
  const bound = table[key];
  if (bound) return bound;
  if (key === "r" && !e.shiftKey) return "reload";
  if (key === "j" && e.shiftKey) return "insight-console";
  if (key === "c" && e.shiftKey) return "insight-inspect";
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
    const unlisten = listen<{ tabId: string; key: Parameters<typeof shortcutForEvent>[0] }>("page-key", (event) => {
      const shortcut = shortcutForEvent(event.payload.key, customShortcutsRef.current);
      if (shortcut) dispatchShortcut(shortcut, handlersRef.current);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.isComposing) return;
      const shortcut = shortcutForEvent(e, customShortcutsRef.current);
      if (!shortcut) return;
      e.preventDefault();
      dispatchShortcut(shortcut, handlersRef.current);
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);
}
