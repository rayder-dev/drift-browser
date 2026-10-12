import { PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";

interface UseDragReorderOptions {
  orientation: "horizontal" | "vertical";
  onReorder: (orderedIds: string[]) => void;
  /** Called once a tab is pulled clear of the strip, with the pointer's
   * screen position in physical pixels. The drag ends there: the tab is
   * going to a window of its own. */
  onDetach?: (id: string, screenX: number, screenY: number) => void;
}

// How far past the strip's long edge a tab has to be pulled before it comes
// away into a window of its own. Far enough that the wobble of an ordinary
// sideways drag never does it; the vertical list gets more room because its
// edge is right against the page.
const DETACH_DISTANCE_PX = { horizontal: 48, vertical: 64 } as const;

/** Whether a pointer at (`x`, `y`) has pulled a dragged tab clear of a
 * strip occupying `rect`. Only the long edges count: past the ends is
 * still the strip, scrolling. */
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

// Below this many pixels of pointer movement, a press-release is just a
// click, not a drag attempt.
const DRAG_START_THRESHOLD_PX = 4;

// How close to the strip's edge the pointer must get before the strip
// starts scrolling itself, and how fast it scrolls once it does.
const EDGE_SCROLL_ZONE_PX = 48;
const EDGE_SCROLL_MAX_PX_PER_FRAME = 14;

/**
 * The full id list with `dragId` moved to where `anchor` points, or `null`
 * when that is where it already is (so a pointermove that changes nothing
 * doesn't push an identical order back through React).
 *
 * Separate from the hook, and pure, because this is the part that has to
 * hold when the rendered strip and the reordered list are not the same list
 * — see `computeDropAnchor`.
 */
export function reorderedBy(
  ids: readonly string[],
  dragId: string,
  anchor: { beforeId: string | null; lastId: string | null },
): string[] | null {
  if (!ids.includes(dragId)) return null;
  const rest = ids.filter((id) => id !== dragId);
  let insertAt: number;
  if (anchor.beforeId === null) {
    // Past the last rendered tab — which is not necessarily the last tab, so
    // it goes after that one rather than at the end of the whole list.
    if (anchor.lastId === null || anchor.lastId === dragId) return null;
    insertAt = rest.indexOf(anchor.lastId) + 1;
  } else {
    // Hovering its own place is not a move.
    if (anchor.beforeId === dragId) return null;
    insertAt = rest.indexOf(anchor.beforeId);
  }
  if (insertAt < 0) return null;
  const next = [...rest.slice(0, insertAt), dragId, ...rest.slice(insertAt)];
  return next.every((id, i) => id === ids[i]) ? null : next;
}

/**
 * Minimal, dependency-free pointer-based reorder controller shared by
 * HorizontalTabBar and VerticalTabList: pointerdown on an item arms a
 * potential drag (without capturing the pointer yet), pointermove past a
 * small threshold actually starts it — capturing the pointer and computing
 * the target index from sibling midpoints (of elements tagged with
 * `data-drag-id`) — and pointerup just ends the gesture (the reorder already
 * committed live on the last pointermove).
 */
export function useDragReorder(
  ids: string[],
  { orientation, onReorder, onDetach }: UseDragReorderOptions,
) {
  const containerRef = useRef<HTMLElement | null>(null);
  const draggingIdRef = useRef<string | null>(null);
  const idsRef = useRef(ids);
  idsRef.current = ids;
  const onDetachRef = useRef(onDetach);
  onDetachRef.current = onDetach;

  // Pointerdown that *might* become a drag — captured lazily once movement
  // crosses the threshold, so a plain click never calls setPointerCapture at
  // all. Capturing unconditionally on pointerdown used to retarget the
  // browser's synthesized `click` event to this wrapper instead of whatever
  // was actually pressed (the tab row's own onClick, several DOM levels in),
  // per the pointer capture spec's compatibility-mouse-event rules — so
  // clicking a tab to switch to it silently did nothing.
  const pendingRef = useRef<{ id: string; pointerId: number; startX: number; startY: number } | null>(
    null,
  );

  const [draggingId, setDraggingId] = useState<string | null>(null);

  // Auto-scroll state. The strip overflows and scrolls (see TabBar.module
  // .css's `overflow-x: auto`), and nothing previously scrolled it during a
  // drag — so with enough tabs open, a tab could not be dragged past the
  // visible edge at all: `computeTargetIndex` only ever sees the rendered
  // children, so the furthest reachable position was whatever happened to
  // be on screen when the drag started.
  const edgeScrollRef = useRef<{ raf: number | null; velocity: number }>({
    raf: null,
    velocity: 0,
  });

  function stopEdgeScroll() {
    const state = edgeScrollRef.current;
    if (state.raf !== null) {
      cancelAnimationFrame(state.raf);
      state.raf = null;
    }
    state.velocity = 0;
  }

  /** Scrolls the strip while the pointer sits near one of its edges, at a
   * speed proportional to how far into the edge zone it is. */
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
    if (state.raf !== null) return; // already running

    const step = () => {
      const el = containerRef.current;
      const current = edgeScrollRef.current;
      if (!el || current.velocity === 0 || !draggingIdRef.current) {
        current.raf = null;
        return;
      }
      if (orientation === "horizontal") el.scrollLeft += current.velocity;
      else el.scrollTop += current.velocity;
      current.raf = requestAnimationFrame(step);
    };
    state.raf = requestAnimationFrame(step);
  }

  /** Where the pointer says the drag should land, named by the *id* it
   * should go in front of (`beforeId: null` meaning "past the last one",
   * with `lastId` naming that last one).
   *
   * Ids, not an index. The strip reorders more tabs than it renders: a
   * collapsed group's tabs stay in the id list but have no element (see
   * HorizontalTabBar), so an index into the rendered children is not an
   * index into the list being reordered — with one group collapsed, dropping
   * a tab at the far right of the strip landed it in the middle of the real
   * order. An id survives that mismatch because it means the same thing in
   * both lists. */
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
    // Don't arm a drag for pointerdowns that landed on a button inside the
    // tab (close, expand, pin, …) — those have their own click handling.
    if ((e.target as HTMLElement).closest("button")) return;
    pendingRef.current = { id, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY };
  }

  function handlePointerMove(e: ReactPointerEvent) {
    // No button held means the gesture is over, whatever this hook last
    // heard. The page below the strip is a separate webview: releasing the
    // button over it delivers the `pointerup` there, never here, and the
    // tabs then went on following a bare hover as if still being dragged.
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
      // Threshold crossed — this is actually a drag now.
      draggingIdRef.current = pending.id;
      setDraggingId(pending.id);
      e.currentTarget.setPointerCapture(pending.pointerId);
      return handlePointerMove(e);
    }

    const strip = containerRef.current;
    if (onDetach && strip && isPulledOut(strip.getBoundingClientRect(), e.clientX, e.clientY, orientation)) {
      detach(dragId, e.screenX, e.screenY);
      return;
    }

    const pos = orientation === "horizontal" ? e.clientX : e.clientY;
    updateEdgeScroll(pos);
    const anchor = computeDropAnchor(pos);
    if (!anchor) return;

    const next = reorderedBy(idsRef.current, dragId, anchor);
    if (next) onReorder(next);
  }

  function detach(dragId: string, screenX: number, screenY: number) {
    endDrag();
    const scale = window.devicePixelRatio || 1;
    onDetachRef.current?.(dragId, Math.round(screenX * scale), Math.round(screenY * scale));
  }

  function endDrag() {
    pendingRef.current = null;
    draggingIdRef.current = null;
    stopEdgeScroll();
    setDraggingId(null);
  }

  // Recovery for gestures that never deliver `pointerup`/`pointercancel`.
  // Pointer capture normally guarantees one of the two, but an abrupt
  // window deactivation (an OS dialog stealing focus, the window being
  // minimised mid-drag) can leave the gesture hanging — and with it a tab
  // stuck in its lifted visual state and an auto-scroll loop still running.
  // Both listeners are cheap and idempotent: `endDrag` on an already-ended
  // drag does nothing.
  useEffect(() => {
    function handleInterrupt() {
      if (draggingIdRef.current || pendingRef.current) endDrag();
    }
    function handleVisibility() {
      if (document.hidden) handleInterrupt();
    }
    window.addEventListener("blur", handleInterrupt);
    document.addEventListener("visibilitychange", handleVisibility);
    // A release anywhere in this document ends it too, not only one on the
    // dragged tab's own node — capture can be lost on the way (the node
    // moved in the DOM by a reorder, the pointer crossed into the page's
    // webview and back).
    window.addEventListener("pointerup", handleInterrupt);
    window.addEventListener("pointercancel", handleInterrupt);
    // Pulled straight off the chrome onto the page below — a separate
    // webview, so this document hears nothing more of the gesture. With the
    // button still held that is a tab being dragged out.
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
      document.documentElement.removeEventListener("pointerleave", handleLeave);
      // Never leave a rAF loop behind on unmount.
      stopEdgeScroll();
    };
    // `endDrag`/`stopEdgeScroll` only touch refs and a setState, so they are
    // stable in behaviour across renders and don't belong in the deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The only other way a drag ends besides `pointerup`/`pointercancel` on
  // the dragged item's own node: that node disappears out from under the
  // pointer. Closing the dragged tab by some other route while the button is
  // still held (its own keyboard shortcut, a backend-driven close, a crash)
  // unmounts the element holding pointer capture — which does not reliably
  // fire `pointerup`/`pointercancel` on it (browsers raise
  // `lostpointercapture` instead, which nothing here listens for). Without
  // this, `draggingIdRef` stays pinned to the now-gone id forever:
  // `reorderedBy` always returns `null` for an id no longer in `ids`, so no
  // further drag on *any* tab does anything until a window blur/hide happens
  // to call `endDrag` for an unrelated reason.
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
      onPointerUp: endDrag,
      onPointerCancel: endDrag,
    }),
  };
}
