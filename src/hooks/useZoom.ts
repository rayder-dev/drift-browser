import { useCallback, useEffect, useState } from "react";
import { listen } from "../lib/events";
import { getZoom, resetZoom as apiResetZoom, setZoom as apiSetZoom } from "../lib/ipcApi";
import { useResetOnChange } from "./useResetOnChange";

const ZOOM_LEVELS = [
  0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5,
];
const MIN_ZOOM = ZOOM_LEVELS[0];
const MAX_ZOOM = ZOOM_LEVELS[ZOOM_LEVELS.length - 1];
const ZOOM_EPSILON = 0.001;

export function nextZoomLevel(factor: number): number {
  return ZOOM_LEVELS.find((level) => level > factor + ZOOM_EPSILON) ?? MAX_ZOOM;
}

export function prevZoomLevel(factor: number): number {
  const below = ZOOM_LEVELS.filter((level) => level < factor - ZOOM_EPSILON);
  return below.length > 0 ? below[below.length - 1] : MIN_ZOOM;
}

export function useZoom(activeTabId: string | null) {
  const [zoom, setZoomState] = useState(1.0);

  useResetOnChange(activeTabId, () => setZoomState(1.0));

  useEffect(() => {
    if (!activeTabId) return;
    let cancelled = false;
    void getZoom(activeTabId)
      .then((factor) => {
        if (!cancelled) setZoomState(factor);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [activeTabId]);

  useEffect(() => {
    const unlisten = listen<{ id: string; factor: number }>("tab-zoom-changed", (event) => {
      if (event.payload.id === activeTabId) setZoomState(event.payload.factor);
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [activeTabId]);

  const apply = useCallback(
    (factor: number) => {
      if (!activeTabId) return;
      const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, factor));
      setZoomState(clamped);
      void apiSetZoom(activeTabId, clamped);
    },
    [activeTabId],
  );

  const zoomIn = useCallback(() => apply(nextZoomLevel(zoom)), [apply, zoom]);
  const zoomOut = useCallback(() => apply(prevZoomLevel(zoom)), [apply, zoom]);
  const resetZoom = useCallback(() => {
    if (!activeTabId) return;
    setZoomState(1.0);
    void apiResetZoom(activeTabId);
  }, [activeTabId]);

  return { zoom, zoomIn, zoomOut, resetZoom };
}
