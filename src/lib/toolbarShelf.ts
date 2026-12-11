import { PointerEvent as ReactPointerEvent, useSyncExternalStore } from "react";

export type ToolId = "downloads" | "extensions" | "media" | "pip" | "translate";
export const TOOL_IDS: readonly ToolId[] = ["downloads", "extensions", "media", "pip", "translate"];
export type ToolZone = "toolbar" | "shelf";

export type PluginToolId = `plugin:${string}`;
export type AnyToolId = ToolId | PluginToolId;

export function pluginToolId(pluginId: string, command: string): PluginToolId {
  return `plugin:${pluginId}:${command}`;
}

function isPluginTool(id: AnyToolId): id is PluginToolId {
  return id.startsWith("plugin:");
}

const DEFAULT_PINNED: readonly ToolId[] = ["downloads", "extensions", "translate"];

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
    void 0;
  }
  emitPinned();
}

export function setToolPinned(id: AnyToolId, on: boolean) {
  if (isPluginTool(id)) {
    setPluginToolPinned(id, on);
    return;
  }
  if (pinned.includes(id) === on) return;
  pinned = TOOL_IDS.filter((tool) => (tool === id ? on : pinned.includes(tool)));
  try {
    localStorage.setItem(KEY, JSON.stringify(pinned));
  } catch {
    void 0;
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

export function useShelvedPluginTools(): readonly string[] {
  return useSyncExternalStore(
    (listener) => {
      pinnedListeners.add(listener);
      return () => pinnedListeners.delete(listener);
    },
    () => shelvedPlugins,
  );
}

export function usePinnedTools(): readonly ToolId[] {
  return useSyncExternalStore(
    (listener) => {
      pinnedListeners.add(listener);
      return () => pinnedListeners.delete(listener);
    },
    () => pinned,
  );
}

export interface ToolDrag {
  id: AnyToolId;
  from: ToolZone;
  x: number;
  y: number;
  zone: ToolZone | null;
}

const DRAG_START_PX = 5;
let drag: ToolDrag | null = null;
const dragListeners = new Set<() => void>();

function setDrag(next: ToolDrag | null) {
  drag = next;
  for (const listener of dragListeners) listener();
}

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

export function beginToolDrag(event: ReactPointerEvent, id: AnyToolId, from: ToolZone) {
  if (event.button !== 0) return;
  const startX = event.clientX;
  const startY = event.clientY;
  let started = false;

  const onMove = (e: PointerEvent) => {
    if (e.buttons === 0) return finish(null);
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
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", onCancel);
    if (!started) return;
    if (e) {
      const zone = zoneAt(e.clientX, e.clientY);
      if (zone === "toolbar" && from === "shelf") setToolPinned(id, true);
      else if (zone === "shelf" && from === "toolbar") setToolPinned(id, false);
    }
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
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") finish(null);
  };

  document.addEventListener("pointermove", onMove);
  document.addEventListener("pointerup", onUp);
  document.addEventListener("pointercancel", onCancel);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("blur", onCancel);
}
