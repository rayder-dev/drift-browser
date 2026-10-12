import type { DragEvent } from "react";

/** What a dragged bookmark (or a whole site's worth) carries: the addresses. */
const DRAG_TYPE = "application/x-drift-bookmarks";

/** Starts dragging `urls` — a row's own address, or every address in a group. */
export function startBookmarkDrag(e: DragEvent, urls: string[]) {
  e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(urls));
  e.dataTransfer.effectAllowed = "move";
}

/** Whether what is being dragged over a target is one of ours. */
export function carriesBookmarks(e: DragEvent): boolean {
  return e.dataTransfer.types.includes(DRAG_TYPE);
}

/** The addresses that were dropped; empty when the drag is not one of ours. */
export function droppedBookmarks(e: DragEvent): string[] {
  try {
    const urls: unknown = JSON.parse(e.dataTransfer.getData(DRAG_TYPE));
    return Array.isArray(urls) ? urls.filter((u): u is string => typeof u === "string") : [];
  } catch {
    return [];
  }
}
