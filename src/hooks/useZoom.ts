import { useCallback, useEffect, useState } from "react";
import { listen } from "../lib/events";
import { getZoom, resetZoom as apiResetZoom, setZoom as apiSetZoom } from "../lib/tauriApi";
import { useResetOnChange } from "./useResetOnChange";

/** The levels Ctrl+= / Ctrl+- step through, smallest first.
 *
 * A ladder rather than a fixed ±0.1, which is what this used to add to the
 * current factor. Two things were wrong with a linear step. It is the wrong
 * *shape*: a tenth is a huge jump at 30% and an imperceptible one at 400%,
 * where the same fraction of apparent size needs a much larger absolute
 * step — so getting from 100% to the 500% ceiling took forty presses.
 * And repeated float addition drifts (`1 + 0.1 * 3` is
 * 1.3000000000000003), so the stored factor slowly stopped being any of the
 * round numbers the readout claimed it was. Stepping between fixed table
 * entries is exact by construction.
 *
 * The values, and the ends matching `ZOOM_MIN`/`ZOOM_MAX` in
 * src-tauri/src/settings/storage.rs, are the ones every major browser
 * ships. */
const ZOOM_LEVELS = [
  0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5,
];
const MIN_ZOOM = ZOOM_LEVELS[0];
const MAX_ZOOM = ZOOM_LEVELS[ZOOM_LEVELS.length - 1];
// Half the smallest gap in the table, so a factor already sitting on a rung
// isn't treated as being just below or above it by float noise.
const ZOOM_EPSILON = 0.001;

/** The next rung strictly above `factor`, or the top one. */
export function nextZoomLevel(factor: number): number {
  return ZOOM_LEVELS.find((level) => level > factor + ZOOM_EPSILON) ?? MAX_ZOOM;
}

/** The next rung strictly below `factor`, or the bottom one. Works from a
 * factor that isn't on the ladder at all, which is the ordinary case after
 * Ctrl+scroll — WebView2 zooms continuously and reports whatever it landed
 * on. */
export function prevZoomLevel(factor: number): number {
  const below = ZOOM_LEVELS.filter((level) => level < factor - ZOOM_EPSILON);
  return below.length > 0 ? below[below.length - 1] : MIN_ZOOM;
}

export function useZoom(activeTabId: string | null) {
  const [zoom, setZoomState] = useState(1.0);

  // Zoom is tracked per-tab on the backend (see commands/zoom.rs); reload it
  // whenever the active tab changes rather than trying to keep a client-side
  // map in sync with every tab's independent zoom level.
  //
  // Cleared for *every* change of tab, not only for having no tab at all.
  // The figure is fetched, so there is a gap before the new tab's own level
  // arrives, and the readout used to spend it showing the previous tab's:
  // switching away from a page at 150% left "150%" sitting in the toolbar
  // over a page at 100%. 100% claims nothing — the indicator hides itself at
  // exactly 1.0 — which is the honest thing to show while the answer is
  // still on its way.
  useResetOnChange(activeTabId, () => setZoomState(1.0));

  useEffect(() => {
    if (!activeTabId) return;
    let cancelled = false;
    void getZoom(activeTabId).then((factor) => {
      if (!cancelled) setZoomState(factor);
    });
    return () => {
      cancelled = true;
    };
  }, [activeTabId]);

  // The engine zooms on Ctrl+scroll by itself (WebView2 ships zoom control
  // on), so a level can change without this hook having asked for it. Rust
  // records those and reports them here — see
  // `commands::zoom::install_zoom_tracking`. Without this the readout in the
  // toolbar stayed on whatever it last set until the tab was switched away
  // from and back.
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
