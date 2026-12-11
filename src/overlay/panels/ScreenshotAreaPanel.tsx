import { PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { emitTo } from "@ipc/event";
import { captureWindowLayers, hideOverlay, stashScreenshot } from "../../lib/ipcApi";
import { windowLabel } from "../../lib/windowLabel";
import { t } from "../../i18n";
import styles from "./ScreenshotAreaPanel.module.css";

export interface ScreenshotAreaPayload {
  tabId: string;
}

const MIN_SIZE = 8;

interface Selection {
  x: number;
  y: number;
  width: number;
  height: number;
}

const between = (a: number, b: number): [number, number] => (a < b ? [a, b] : [b, a]);

const loadImage = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("a part of the window could not be read"));
    img.src = src;
  });

async function captureWindowArea(area: Selection): Promise<string> {
  const { width, height, layers } = await captureWindowLayers();
  const images = await Promise.all(layers.map((l) => loadImage(l.dataUrl)));
  const scale = images[0].naturalWidth / width || 1;
  const x = Math.max(0, Math.round(area.x * scale));
  const y = Math.max(0, Math.round(area.y * scale));
  const w = Math.max(1, Math.min(Math.round(area.width * scale), Math.round(width * scale) - x));
  const h = Math.max(1, Math.min(Math.round(area.height * scale), Math.round(height * scale) - y));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no canvas");
  layers.forEach((l, i) => ctx.drawImage(images[i], l.x * scale - x, l.y * scale - y, l.width * scale, l.height * scale));
  return canvas.toDataURL("image/png");
}

export function ScreenshotAreaPanel(_props: { payload: ScreenshotAreaPayload }) {
  const start = useRef<{ x: number; y: number } | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const busy = useRef(false);
  const cancelled = useRef(false);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        cancelled.current = true;
        void hideOverlay();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      cancelled.current = true;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  function selectionTo(x: number, y: number): Selection | null {
    if (!start.current) return null;
    const [x0, x1] = between(start.current.x, Math.min(Math.max(x, 0), window.innerWidth));
    const [y0, y1] = between(start.current.y, Math.min(Math.max(y, 0), window.innerHeight));
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  }

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0) {
      void hideOverlay();
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = { x: e.clientX, y: e.clientY };
    setSelection({ x: e.clientX, y: e.clientY, width: 0, height: 0 });
  }

  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    if (start.current) setSelection(selectionTo(e.clientX, e.clientY));
  }

  function onPointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    const area = selectionTo(e.clientX, e.clientY);
    start.current = null;
    if (!area || area.width < MIN_SIZE || area.height < MIN_SIZE || busy.current) {
      void hideOverlay();
      return;
    }
    busy.current = true;
    captureWindowArea(area)
      .then((dataUrl) => (cancelled.current ? undefined : stashScreenshot(dataUrl)))
      .then(() => (cancelled.current ? undefined : emitTo(windowLabel(), "screenshot-area-done", {})))
      .catch(() => {})
      .finally(() => void hideOverlay());
  }

  return (
    <div
      className={styles.layer}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        start.current = null;
        setSelection(null);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        void hideOverlay();
      }}
    >
      {!selection && <div className={styles.hint}>{t("Drag to choose the area · Esc to cancel")}</div>}
      {selection && selection.width > 0 && selection.height > 0 && (
        <div className={styles.area} style={{ left: selection.x, top: selection.y, width: selection.width, height: selection.height }}>
          <span className={styles.size}>
            {Math.round(selection.width)} × {Math.round(selection.height)}
          </span>
        </div>
      )}
    </div>
  );
}
