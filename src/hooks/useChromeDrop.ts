import { useEffect, useRef } from "react";
import { listen } from "../lib/events";

/** Something let go over the browser's interface — see
 * src-tauri/src/chrome_drop.rs. `x`/`y` are in physical pixels. */
export interface ChromeDropPayload {
  x: number;
  y: number;
  /** `file:` addresses of dropped files, which the browser will open. */
  files: string[];
  /** A link's address, when a link was dragged. */
  url: string | null;
  text: string | null;
}

export type DropTarget = { kind: "tab"; tabId: string } | { kind: "address" } | { kind: "strip" };

/** The addresses a drop asks to open, in order. A dragged link goes where
 * it points; dragged text is read as the address bar reads it — an address,
 * or else a search. */
export function dropDestinations(payload: ChromeDropPayload, resolve: (text: string) => string): string[] {
  if (payload.files.length > 0) return payload.files;
  if (payload.url) return [payload.url];
  const text = payload.text?.trim();
  return text ? [resolve(text)] : [];
}

/** What sits under (`x`, `y`) in CSS pixels, if it takes drops. */
export function dropTargetAt(x: number, y: number): { target: DropTarget; element: HTMLElement } | null {
  const hit = document.elementFromPoint(x, y);
  if (!hit) return null;
  const tab = hit.closest<HTMLElement>("[data-drop-target='strip'] [data-tab-id]");
  if (tab?.dataset.tabId) return { target: { kind: "tab", tabId: tab.dataset.tabId }, element: tab };
  const address = hit.closest<HTMLElement>("[data-drop-target='address']");
  if (address) return { target: { kind: "address" }, element: address };
  const strip = hit.closest<HTMLElement>("[data-drop-target='strip']");
  if (strip) return { target: { kind: "strip" }, element: strip };
  return null;
}

/**
 * Drops onto the tab strip and the address bar: onto a tab, it opens there;
 * onto the address bar, in the tab in front; onto the strip around the
 * tabs, in a new tab. Every further file after the first opens in a tab of
 * its own. While something is held over a target, the target is marked
 * with `data-drop-hover` (styled in globals.css).
 */
export function useChromeDrop(
  onDrop: (target: DropTarget, destinations: string[]) => void,
  resolve: (text: string) => string,
) {
  const handlers = useRef({ onDrop, resolve });
  useEffect(() => {
    handlers.current = { onDrop, resolve };
  });

  useEffect(() => {
    let hovered: HTMLElement | null = null;
    const mark = (element: HTMLElement | null) => {
      if (hovered === element) return;
      hovered?.removeAttribute("data-drop-hover");
      hovered = element;
      hovered?.setAttribute("data-drop-hover", "");
    };
    const scale = () => window.devicePixelRatio || 1;

    const drag = listen<{ phase: "over" | "leave"; x: number; y: number }>("chrome-drag", (e) => {
      if (e.payload.phase === "leave") mark(null);
      else mark(dropTargetAt(e.payload.x / scale(), e.payload.y / scale())?.element ?? null);
    });
    const drop = listen<ChromeDropPayload>("chrome-drop", (e) => {
      mark(null);
      const hit = dropTargetAt(e.payload.x / scale(), e.payload.y / scale());
      if (!hit) return;
      const destinations = dropDestinations(e.payload, handlers.current.resolve);
      if (destinations.length > 0) handlers.current.onDrop(hit.target, destinations);
    });
    // The interface's own images and links are not things to drag: a tab's
    // favicon dropped onto the next tab would open the icon there. Text
    // selected in a box (the address bar) still drags, into a page or back.
    const refuseDrag = (e: DragEvent) => {
      if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) e.preventDefault();
    };
    document.addEventListener("dragstart", refuseDrag);
    return () => {
      document.removeEventListener("dragstart", refuseDrag);
      mark(null);
      drag.then((fn) => fn());
      drop.then((fn) => fn());
    };
  }, []);
}
