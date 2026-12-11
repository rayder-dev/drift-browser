import type { DragEvent } from "react";

const DRAG_TYPE = "application/x-drift-bookmarks";

export function startBookmarkDrag(e: DragEvent, urls: string[]) {
  e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(urls));
  e.dataTransfer.effectAllowed = "move";
}

export function carriesBookmarks(e: DragEvent): boolean {
  return e.dataTransfer.types.includes(DRAG_TYPE);
}

export function droppedBookmarks(e: DragEvent): string[] {
  try {
    const urls: unknown = JSON.parse(e.dataTransfer.getData(DRAG_TYPE));
    return Array.isArray(urls) ? urls.filter((u): u is string => typeof u === "string") : [];
  } catch {
    return [];
  }
}
