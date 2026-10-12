import { PointerEvent as ReactPointerEvent, useSyncExternalStore } from "react";

// The toolbar's movable tools. Split view, picture-in-picture and the
// tabs-with-sound list sit behind the chevron next to the "more" button (the
// shelf) until they are dragged out onto the toolbar; downloads, extensions and
// the translator sit on the toolbar until they are dragged onto the chevron.
// Only the tracker counter never moves.
//
// Kept in localStorage of the chrome webview: it is a per-person layout choice
// that every window of the browser shares (the `storage` event carries a
// change from one window to the others), and it needs no round trip to Rust.

export type ToolId = "downloads" | "extensions" | "media" | "pip" | "translate" | "split";
/** Also the order they appear in, on the toolbar and in the shelf. */
export const TOOL_IDS: readonly ToolId[] = ["downloads", "extensions", "media", "pip", "translate", "split"];
export type ToolZone = "toolbar" | "shelf";

/** A button a plugin put on the toolbar: `plugin:<plugin id>:<command>`. It
 * moves like the built-in tools, but the plugins come and go, so what is kept
 * is the ones tucked away (a new one starts on the toolbar). */
export type PluginToolId = `plugin:${string}`;
export type AnyToolId = ToolId | PluginToolId;

export function pluginToolId(pluginId: string, command: string): PluginToolId {
  return `plugin:${pluginId}:${command}`;
}

function isPluginTool(id: AnyToolId): id is PluginToolId {
  return id.startsWith("plugin:");
}

/** On the toolbar until the person says otherwise. */
const DEFAULT_PINNED: readonly ToolId[] = ["downloads", "extensions", "translate"];

// The first version kept only the tools pinned out of the shelf, in this key.
const LEGACY_KEY = "drift.toolbarPinned";
const KEY = "drift.toolbarTools";

function listOf(raw: string | null): unknown[] | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function read(): readonly ToolId[] {
  try {
    const saved = listOf(localStorage.getItem(KEY));
    if (saved) return TOOL_IDS.filter((id) => saved.includes(id));
    const legacy = listOf(localStorage.getItem(LEGACY_KEY)) ?? [];
    return TOOL_IDS.filter((id) => DEFAULT_PINNED.includes(id) || legacy.includes(id));
  } catch {
    return DEFAULT_PINNED;
  }
}

let pinned: readonly ToolId[] = read();
const pinnedListeners = new Set<() => void>();

function emitPinned() {
  for (const listener of pinnedListeners) listener();
}

const SHELVED_PLUGINS_KEY = "drift.toolbarShelvedPlugins";

function readShelvedPlugins(): readonly string[] {
  try {
    const saved = listOf(localStorage.getItem(SHELVED_PLUGINS_KEY));
    return saved ? saved.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

let shelvedPlugins: readonly string[] = readShelvedPlugins();

function setPluginToolPinned(id: PluginToolId, on: boolean) {
  if (shelvedPlugins.includes(id) !== on) return;
  shelvedPlugins = on ? shelvedPlugins.filter((tool) => tool !== id) : [...shelvedPlugins, id];
  try {
    localStorage.setItem(SHELVED_PLUGINS_KEY, JSON.stringify(shelvedPlugins));
  } catch {
    // Storage blocked: the choice still holds until the window closes.
  }
  emitPinned();
}

/** Puts `id` on the toolbar (`true`) or back on the shelf (`false`). */
export function setToolPinned(id: AnyToolId, on: boolean) {
  if (isPluginTool(id)) {
    setPluginToolPinned(id, on);
    return;
  }
  if (pinned.includes(id) === on) return;
  pinned = TOOL_IDS.filter((tool) => (tool === id ? on : pinned.includes(tool)));
  try {
    // The whole list, empty included: "nothing pinned" is a choice, not the
    // absence of one.
    localStorage.setItem(KEY, JSON.stringify(pinned));
  } catch {
    // Storage blocked: the choice still holds until the window closes.
  }
  emitPinned();
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== KEY && event.key !== LEGACY_KEY && event.key !== SHELVED_PLUGINS_KEY) return;
    pinned = read();
    shelvedPlugins = readShelvedPlugins();
    emitPinned();
  });
}

/** The plugin buttons currently tucked behind the chevron. */
export function useShelvedPluginTools(): readonly string[] {
  return useSyncExternalStore(
    (listener) => {
      pinnedListeners.add(listener);
      return () => pinnedListeners.delete(listener);
    },
    () => shelvedPlugins,
  );
}

/** The tools currently kept on the toolbar, in their fixed order. */
export function usePinnedTools(): readonly ToolId[] {
  return useSyncExternalStore(
    (listener) => {
      pinnedListeners.add(listener);
      return () => pinnedListeners.delete(listener);
    },
    () => pinned,
  );
}

// ------------------------------------------------------------------ dragging
//
// Pointer-driven rather than HTML5 drag-and-drop: the chrome webview sits
// under a native drop target of its own (see chrome_drop.rs), and the browser's
// own drag events are not worth depending on for moving an icon four pixels.

export interface ToolDrag {
  id: AnyToolId;
  from: ToolZone;
  x: number;
  y: number;
  /** The zone the pointer is over, if any. */
  zone: ToolZone | null;
}

const DRAG_START_PX = 5;
let drag: ToolDrag | null = null;
const dragListeners = new Set<() => void>();

function setDrag(next: ToolDrag | null) {
  drag = next;
  for (const listener of dragListeners) listener();
}

/** The drag in progress, or `null`. */
export function useToolDrag(): ToolDrag | null {
  return useSyncExternalStore(
    (listener) => {
      dragListeners.add(listener);
      return () => dragListeners.delete(listener);
    },
    () => drag,
  );
}

function zoneAt(x: number, y: number): ToolZone | null {
  const zone = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-tool-zone]")?.dataset.toolZone;
  return zone === "toolbar" || zone === "shelf" ? zone : null;
}

/** Starts tracking a possible drag of `id` from `from`. Nothing happens until
 * the pointer has moved a few pixels, so a plain click still clicks. */
export function beginToolDrag(event: ReactPointerEvent, id: AnyToolId, from: ToolZone) {
  if (event.button !== 0) return;
  const startX = event.clientX;
  const startY = event.clientY;
  let started = false;

  const onMove = (e: PointerEvent) => {
    if (!started) {
      if (Math.hypot(e.clientX - startX, e.clientY - startY) < DRAG_START_PX) return;
      started = true;
    }
    setDrag({ id, from, x: e.clientX, y: e.clientY, zone: zoneAt(e.clientX, e.clientY) });
  };

  const finish = (e: PointerEvent | null) => {
    document.removeEventListener("pointermove", onMove);
    document.removeEventListener("pointerup", onUp);
    document.removeEventListener("pointercancel", onCancel);
    if (!started) return;
    if (e) {
      const zone = zoneAt(e.clientX, e.clientY);
      if (zone === "toolbar" && from === "shelf") setToolPinned(id, true);
      else if (zone === "shelf" && from === "toolbar") setToolPinned(id, false);
    }
    // The click that ends this very press must not also press the button.
    const swallow = (c: Event) => {
      c.stopPropagation();
      c.preventDefault();
    };
    document.addEventListener("click", swallow, { capture: true, once: true });
    window.setTimeout(() => document.removeEventListener("click", swallow, true), 0);
    setDrag(null);
  };
  const onUp = (e: PointerEvent) => finish(e);
  const onCancel = () => finish(null);

  document.addEventListener("pointermove", onMove);
  document.addEventListener("pointerup", onUp);
  document.addEventListener("pointercancel", onCancel);
}
