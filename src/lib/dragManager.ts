import { PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { TAB_DRAG_EVENT } from "./bookmarkDrop";

interface UseDragReorderOptions {
  orientation: "horizontal" | "vertical";
  onReorder: (orderedIds: string[]) => void;
  onDetach?: (id: string, screenX: number, screenY: number) => void;
  onContentDrag?: (id: string, inContent: boolean) => void;
  locked?: ReadonlySet<string>;
  onBookmarkDrop?: (id: string, folderId: string | null) => void;
}

export function keepsLockedFirst(ids: readonly string[], locked: ReadonlySet<string> | undefined): boolean {
  if (!locked || locked.size === 0) return true;
  let seenOther = false;
  for (const id of ids) {
    if (locked.has(id)) {
      if (seenOther) return false;
    } else {
      seenOther = true;
    }
  }
  return true;
}

const DETACH_DISTANCE_PX = { horizontal: 48, vertical: 64 } as const;

export function isPulledOut(
  rect: { left: number; right: number; top: number; bottom: number },
  x: number,
  y: number,
  orientation: "horizontal" | "vertical",
): boolean {
  const distance = DETACH_DISTANCE_PX[orientation];
  if (orientation === "horizontal") return y > rect.bottom + distance || y < rect.top - distance;
  return x > rect.right + distance || x < rect.left - distance;
}

export function pullDirection(
  rect: { left: number; right: number; top: number; bottom: number },
  x: number,
  y: number,
  orientation: "horizontal" | "vertical",
): "content" | "away" | null {
  if (!isPulledOut(rect, x, y, orientation)) return null;
  if (orientation === "horizontal") return y > rect.bottom ? "content" : "away";
  return x > rect.right ? "content" : "away";
}

const DRAG_START_THRESHOLD_PX = 4;

const EDGE_SCROLL_ZONE_PX = 48;
const EDGE_SCROLL_MAX_PX_PER_FRAME = 14;

export function reorderedBy(
  ids: readonly string[],
  dragId: string,
  anchor: { beforeId: string | null; lastId: string | null },
): string[] | null {
  if (!ids.includes(dragId)) return null;
  const rest = ids.filter((id) => id !== dragId);
  let insertAt: number;
  if (anchor.beforeId === null) {
    if (anchor.lastId === null || anchor.lastId === dragId) return null;
    insertAt = rest.indexOf(anchor.lastId) + 1;
  } else {
    if (anchor.beforeId === dragId) return null;
    insertAt = rest.indexOf(anchor.beforeId);
  }
  if (insertAt < 0) return null;
  const next = [...rest.slice(0, insertAt), dragId, ...rest.slice(insertAt)];
  return next.every((id, i) => id === ids[i]) ? null : next;
}

export function useDragReorder(
  ids: string[],
  { orientation, onReorder, onDetach, onContentDrag, locked, onBookmarkDrop }: UseDragReorderOptions,
) {
  const containerRef = useRef<HTMLElement | null>(null);
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  const draggingIdRef = useRef<string | null>(null);
  const idsRef = useRef(ids);
  idsRef.current = ids;
  const onDetachRef = useRef(onDetach);
  onDetachRef.current = onDetach;
  const onBookmarkDropRef = useRef(onBookmarkDrop);
  onBookmarkDropRef.current = onBookmarkDrop;
  const overBookmarksRef = useRef<HTMLElement | null>(null);
  const setOverBookmarks = (el: HTMLElement | null) => {
    if (overBookmarksRef.current === el) return;
    overBookmarksRef.current?.removeAttribute("data-drop-hover");
    overBookmarksRef.current = el;
    el?.setAttribute("data-drop-hover", "");
  };
  const onContentDragRef = useRef(onContentDrag);
  onContentDragRef.current = onContentDrag;
  const inContentRef = useRef(false);
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;
  const startOrderRef = useRef<string[] | null>(null);

  const pendingRef = useRef<{ id: string; pointerId: number; startX: number; startY: number } | null>(
    null,
  );

  const [draggingId, setDraggingId] = useState<string | null>(null);

  const edgeScrollRef = useRef<{ raf: number | null; velocity: number }>({
    raf: null,
    velocity: 0,
  });

  const lastPosRef = useRef<number | null>(null);

  function stopEdgeScroll() {
    lastPosRef.current = null;
    const state = edgeScrollRef.current;
    if (state.raf !== null) {
      cancelAnimationFrame(state.raf);
      state.raf = null;
    }
    state.velocity = 0;
  }

  function updateEdgeScroll(clientPos: number) {
    const container = containerRef.current;
    if (!container) return stopEdgeScroll();

    const rect = container.getBoundingClientRect();
    const nearStart = orientation === "horizontal" ? rect.left : rect.top;
    const nearEnd = orientation === "horizontal" ? rect.right : rect.bottom;

    let velocity = 0;
    if (clientPos < nearStart + EDGE_SCROLL_ZONE_PX) {
      const depth = (nearStart + EDGE_SCROLL_ZONE_PX - clientPos) / EDGE_SCROLL_ZONE_PX;
      velocity = -Math.min(depth, 1) * EDGE_SCROLL_MAX_PX_PER_FRAME;
    } else if (clientPos > nearEnd - EDGE_SCROLL_ZONE_PX) {
      const depth = (clientPos - (nearEnd - EDGE_SCROLL_ZONE_PX)) / EDGE_SCROLL_ZONE_PX;
      velocity = Math.min(depth, 1) * EDGE_SCROLL_MAX_PX_PER_FRAME;
    }

    const state = edgeScrollRef.current;
    state.velocity = velocity;
    if (velocity === 0) return stopEdgeScroll();
    if (state.raf !== null) return;

    const step = () => {
      const el = containerRef.current;
      const current = edgeScrollRef.current;
      if (!el || current.velocity === 0 || !draggingIdRef.current) {
        current.raf = null;
        return;
      }
      if (orientation === "horizontal") el.scrollLeft += current.velocity;
      else el.scrollTop += current.velocity;
      const dragId = draggingIdRef.current;
      const pos = lastPosRef.current;
      if (dragId && pos !== null) {
        const anchor = computeDropAnchor(pos);
        const next = anchor ? reorderedBy(idsRef.current, dragId, anchor) : null;
        if (next && keepsLockedFirst(next, lockedRef.current)) onReorderRef.current(next);
      }
      current.raf = requestAnimationFrame(step);
    };
    state.raf = requestAnimationFrame(step);
  }

  function computeDropAnchor(
    clientPos: number,
  ): { beforeId: string | null; lastId: string | null } | null {
    const container = containerRef.current;
    if (!container) return null;
    const children = Array.from(
      container.querySelectorAll<HTMLElement>("[data-drag-id]"),
    );
    if (children.length === 0) return null;
    const lastId = children[children.length - 1].dataset.dragId ?? null;
    for (const child of children) {
      const rect = child.getBoundingClientRect();
      const mid =
        orientation === "horizontal"
          ? rect.left + rect.width / 2
          : rect.top + rect.height / 2;
      if (clientPos < mid) return { beforeId: child.dataset.dragId ?? null, lastId };
    }
    return { beforeId: null, lastId };
  }

  function handlePointerDown(id: string, e: ReactPointerEvent) {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button")) return;
    if (lockedRef.current?.has(id)) return;
    pendingRef.current = { id, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY };
  }

  function handlePointerMove(e: ReactPointerEvent) {
    if (e.buttons === 0 && (draggingIdRef.current || pendingRef.current)) {
      endDrag();
      return;
    }
    const dragId = draggingIdRef.current;
    if (!dragId) {
      const pending = pendingRef.current;
      if (!pending || pending.pointerId !== e.pointerId) return;
      const dx = e.clientX - pending.startX;
      const dy = e.clientY - pending.startY;
      if (Math.hypot(dx, dy) < DRAG_START_THRESHOLD_PX) return;
      draggingIdRef.current = pending.id;
      startOrderRef.current = idsRef.current;
      setDraggingId(pending.id);
      if (onBookmarkDropRef.current) window.dispatchEvent(new CustomEvent(TAB_DRAG_EVENT, { detail: { active: true } }));
      e.currentTarget.setPointerCapture(pending.pointerId);
      return handlePointerMove(e);
    }

    const hit = onBookmarkDropRef.current ? document.elementFromPoint(e.clientX, e.clientY) : null;
    const bar = hit?.closest<HTMLElement>("[data-drop-target='bookmarks']") ?? null;
    setOverBookmarks(bar ? (hit?.closest<HTMLElement>("[data-folder-id]") ?? bar) : null);
    if (bar) {
      if (inContentRef.current) {
        inContentRef.current = false;
        onContentDragRef.current?.(dragId, false);
      }
      return;
    }

    const strip = containerRef.current;
    const direction = strip ? pullDirection(strip.getBoundingClientRect(), e.clientX, e.clientY, orientation) : null;
    if (direction === "away" && onDetachRef.current) {
      detach(dragId, e.screenX, e.screenY);
      return;
    }
    const pulledOut = onContentDragRef.current ? direction === "content" : direction !== null;
    if (onContentDragRef.current) {
      if (pulledOut !== inContentRef.current) {
        inContentRef.current = pulledOut;
        onContentDragRef.current(dragId, pulledOut);
      }
      if (pulledOut) return;
    } else if (onDetach && pulledOut) {
      detach(dragId, e.screenX, e.screenY);
      return;
    }

    const pos = orientation === "horizontal" ? e.clientX : e.clientY;
    lastPosRef.current = pos;
    updateEdgeScroll(pos);
    const anchor = computeDropAnchor(pos);
    if (!anchor) return;

    const next = reorderedBy(idsRef.current, dragId, anchor);
    if (next && keepsLockedFirst(next, lockedRef.current)) onReorder(next);
  }

  function detach(dragId: string, screenX: number, screenY: number) {
    if (inContentRef.current) onContentDragRef.current?.(dragId, false);
    endDrag();
    const scale = window.devicePixelRatio || 1;
    onDetachRef.current?.(dragId, Math.round(screenX * scale), Math.round(screenY * scale));
  }

  function finishDrag() {
    const id = draggingIdRef.current;
    const over = overBookmarksRef.current;
    endDrag();
    if (over && id) onBookmarkDropRef.current?.(id, over.dataset.folderId ?? null);
  }

  function endDrag() {
    setOverBookmarks(null);
    if (draggingIdRef.current && onBookmarkDropRef.current) window.dispatchEvent(new CustomEvent(TAB_DRAG_EVENT, { detail: { active: false } }));
    inContentRef.current = false;
    pendingRef.current = null;
    draggingIdRef.current = null;
    stopEdgeScroll();
    setDraggingId(null);
  }

  useEffect(() => {
    function handleInterrupt() {
      const dragId = draggingIdRef.current;
      if (dragId && inContentRef.current) onContentDragRef.current?.(dragId, false);
      if (draggingIdRef.current || pendingRef.current) endDrag();
    }
    function handleVisibility() {
      if (document.hidden) handleInterrupt();
    }
    window.addEventListener("blur", handleInterrupt);
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("pointerup", handleInterrupt);
    window.addEventListener("pointercancel", handleInterrupt);
    function handleEscape(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      const dragId = draggingIdRef.current;
      if (!dragId) return;
      e.preventDefault();
      e.stopPropagation();
      if (inContentRef.current) onContentDragRef.current?.(dragId, false);
      const start = startOrderRef.current;
      if (start && start.some((id, i) => id !== idsRef.current[i])) onReorderRef.current(start);
      endDrag();
    }
    window.addEventListener("keydown", handleEscape, true);
    function handleLeave(e: PointerEvent) {
      const dragId = draggingIdRef.current;
      if (dragId && e.buttons !== 0 && onDetachRef.current) detach(dragId, e.screenX, e.screenY);
    }
    document.documentElement.addEventListener("pointerleave", handleLeave);
    return () => {
      window.removeEventListener("blur", handleInterrupt);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("pointerup", handleInterrupt);
      window.removeEventListener("pointercancel", handleInterrupt);
      window.removeEventListener("keydown", handleEscape, true);
      document.documentElement.removeEventListener("pointerleave", handleLeave);
      stopEdgeScroll();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (draggingIdRef.current && !ids.includes(draggingIdRef.current)) endDrag();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids]);

  return {
    containerRef,
    draggingId,
    getDragProps: (id: string) => ({
      "data-drag-id": id,
      onPointerDown: (e: ReactPointerEvent) => handlePointerDown(id, e),
      onPointerMove: handlePointerMove,
      onPointerUp: finishDrag,
      onPointerCancel: endDrag,
    }),
  };
}
