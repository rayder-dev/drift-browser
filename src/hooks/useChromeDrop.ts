import { useEffect, useRef } from "react";
import { listen } from "../lib/events";

export interface ChromeDropPayload {
  x: number;
  y: number;
  files: string[];
  url: string | null;
  text: string | null;
}

export type DropTarget = { kind: "tab"; tabId: string } | { kind: "address" } | { kind: "strip" };

export function dropDestinations(payload: ChromeDropPayload, resolve: (text: string) => string): string[] {
  if (payload.files.length > 0) return payload.files;
  if (payload.url) return [payload.url];
  const text = payload.text?.trim();
  return text ? [resolve(text)] : [];
}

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
