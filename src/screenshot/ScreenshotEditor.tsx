import { PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  Copy,
  Crop,
  MousePointer2,
  MoveUpRight,
  Pencil,
  Save,
  Square,
  Type,
  Undo2,
} from "lucide-react";
import { useTheme } from "../hooks/useTheme";
import { saveScreenshot, takePendingScreenshot } from "../lib/tauriApi";
import styles from "./ScreenshotEditor.module.css";
import { useDialogs } from "../components/Modal/useDialogs";
import { t } from "../i18n";

type Tool = "select" | "crop" | "rect" | "arrow" | "pen" | "text";

interface DrawOp {
  tool: Exclude<Tool, "select" | "crop">;
  color: string;
  points: { x: number; y: number }[];
  text?: string;
}

const COLORS = ["#ef4b4b", "#f59e0b", "#22c55e", "#5b8cff", "#ffffff", "#111827"];

// Conservative canvas backend limits (Chromium: ~16384px per side, ~268M px
// total) — a full-page capture of a very long page can exceed these.
const MAX_CANVAS_DIMENSION_PX = 16384;
const MAX_CANVAS_AREA_PX = 268_000_000;

function distance(a: { x: number; y: number }, b: { x: number; y: number }) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function drawOp(ctx: CanvasRenderingContext2D, op: DrawOp) {
  ctx.strokeStyle = op.color;
  ctx.fillStyle = op.color;
  ctx.lineWidth = 3;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  if (op.points.length === 0) return;
  const [start] = op.points;
  const end = op.points[op.points.length - 1];

  switch (op.tool) {
    case "rect":
      ctx.strokeRect(start.x, start.y, end.x - start.x, end.y - start.y);
      break;
    case "arrow": {
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();
      const angle = Math.atan2(end.y - start.y, end.x - start.x);
      const headLen = Math.max(10, distance(start, end) * 0.15);
      ctx.beginPath();
      ctx.moveTo(end.x, end.y);
      ctx.lineTo(
        end.x - headLen * Math.cos(angle - Math.PI / 6),
        end.y - headLen * Math.sin(angle - Math.PI / 6),
      );
      ctx.moveTo(end.x, end.y);
      ctx.lineTo(
        end.x - headLen * Math.cos(angle + Math.PI / 6),
        end.y - headLen * Math.sin(angle + Math.PI / 6),
      );
      ctx.stroke();
      break;
    }
    case "pen":
      ctx.beginPath();
      ctx.moveTo(op.points[0].x, op.points[0].y);
      for (const p of op.points.slice(1)) ctx.lineTo(p.x, p.y);
      ctx.stroke();
      break;
    case "text":
      if (op.text) {
        ctx.font = "28px sans-serif";
        ctx.textBaseline = "top";
        ctx.fillText(op.text, start.x, start.y);
      }
      break;
  }
}

// Full-page/area screenshot editor — opened as a tab (browser://screenshot)
// right after a capture; picks up the just-captured image via
// takePendingScreenshot() rather than being passed it directly (a
// multi-megabyte data URL has nowhere reasonable to go through a tab's own
// creation URL). See src-tauri/src/commands/screenshot.rs.
export function ScreenshotEditor() {
  useTheme();
  const dialogs = useDialogs();

  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [tool, setTool] = useState<Tool>("select");
  const [color, setColor] = useState(COLORS[0]);
  const [ops, setOps] = useState<DrawOp[]>([]);
  const [draft, setDraft] = useState<DrawOp | null>(null);
  const [cropRect, setCropRect] = useState<{ x: number; y: number; w: number; h: number } | null>(
    null,
  );
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const savedMessageTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (savedMessageTimer.current) clearTimeout(savedMessageTimer.current);
    },
    [],
  );

  function flashSavedMessage(message: string, ms: number) {
    setSavedMessage(message);
    if (savedMessageTimer.current) clearTimeout(savedMessageTimer.current);
    savedMessageTimer.current = setTimeout(() => setSavedMessage(null), ms);
  }

  const baseCanvasRef = useRef<HTMLCanvasElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);
  const draggingRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    void takePendingScreenshot().then((dataUrl) => {
      if (!dataUrl) {
        setLoaded(true);
        return;
      }
      const img = new Image();
      img.onload = () => {
        setImage(img);
        setLoaded(true);
      };
      img.src = dataUrl;
    });
  }, []);

  // Paints the base (photographic) canvas once per image/crop, and the
  // overlay (annotations) canvas on every ops/draft/crop-selection change —
  // kept separate so redrawing an in-progress pen stroke every pointermove
  // never has to re-decode/re-draw the (potentially large) screenshot itself.
  useEffect(() => {
    const canvas = baseCanvasRef.current;
    if (!canvas || !image) return;
    // A full-page capture can be taller than a canvas backend will actually
    // allocate (Chromium: ~16384px per side, ~268M px total) — past that,
    // `drawImage`/`toDataURL` silently no-op or throw, leaving a blank
    // canvas and a broken Save/Copy with nothing telling the user why.
    // Downscaling to fit is transparent to the rest of this component: every
    // pointer coordinate is already mapped through `canvas.width / rect.width`
    // (see `toCanvasPoint` below), not an assumed 1:1 pixel size.
    const scale = Math.min(
      1,
      MAX_CANVAS_DIMENSION_PX / image.width,
      MAX_CANVAS_DIMENSION_PX / image.height,
      Math.sqrt(MAX_CANVAS_AREA_PX / (image.width * image.height)),
    );
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const ctx = canvas.getContext("2d");
    if (ctx) ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  }, [image]);

  const redrawOverlay = useCallback(() => {
    const canvas = overlayCanvasRef.current;
    const base = baseCanvasRef.current;
    if (!canvas || !base) return;
    canvas.width = base.width;
    canvas.height = base.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const op of ops) drawOp(ctx, op);
    if (draft) drawOp(ctx, draft);
    if (cropRect) {
      ctx.save();
      ctx.fillStyle = "rgba(0,0,0,0.45)";
      ctx.fillRect(0, 0, canvas.width, 0 + cropRect.y);
      ctx.fillRect(0, cropRect.y, cropRect.x, cropRect.h);
      ctx.fillRect(cropRect.x + cropRect.w, cropRect.y, canvas.width - cropRect.x - cropRect.w, cropRect.h);
      ctx.fillRect(0, cropRect.y + cropRect.h, canvas.width, canvas.height - cropRect.y - cropRect.h);
      ctx.strokeStyle = "#5b8cff";
      ctx.lineWidth = 2;
      ctx.strokeRect(cropRect.x, cropRect.y, cropRect.w, cropRect.h);
      ctx.restore();
    }
  }, [ops, draft, cropRect]);

  useEffect(() => {
    redrawOverlay();
  }, [redrawOverlay, image]);

  function toCanvasPoint(e: ReactPointerEvent<HTMLCanvasElement>) {
    const canvas = overlayCanvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return { x: (e.clientX - rect.left) * scaleX, y: (e.clientY - rect.top) * scaleY };
  }

  function handlePointerDown(e: ReactPointerEvent<HTMLCanvasElement>) {
    if (tool === "select" || !image) return;
    const point = toCanvasPoint(e);
    draggingRef.current = point;
    if (tool === "crop") {
      setCropRect({ x: point.x, y: point.y, w: 0, h: 0 });
      return;
    }
    if (tool === "text") {
      // Asked in the page's own dialog, not with `prompt()` — see useDialogs.
      // No drag for this tool: the pointer comes up while the dialog is open.
      draggingRef.current = null;
      const textColor = color;
      void dialogs.prompt(t("Text to add")).then((text) => {
        if (text && text.trim()) {
          setOps((prev) => [...prev, { tool: "text", color: textColor, points: [point], text: text.trim() }]);
        }
      });
      return;
    }
    setDraft({ tool, color, points: [point] });
  }

  function handlePointerMove(e: ReactPointerEvent<HTMLCanvasElement>) {
    if (!draggingRef.current) return;
    const point = toCanvasPoint(e);
    if (tool === "crop") {
      const start = draggingRef.current;
      setCropRect({
        x: Math.min(start.x, point.x),
        y: Math.min(start.y, point.y),
        w: Math.abs(point.x - start.x),
        h: Math.abs(point.y - start.y),
      });
      return;
    }
    setDraft((prev) => {
      if (!prev) return prev;
      if (prev.tool === "pen") return { ...prev, points: [...prev.points, point] };
      return { ...prev, points: [prev.points[0], point] };
    });
  }

  function handlePointerUp() {
    draggingRef.current = null;
    if (draft) {
      setOps((prev) => [...prev, draft]);
      setDraft(null);
    }
  }

  function undo() {
    setOps((prev) => prev.slice(0, -1));
  }

  function applyCrop() {
    if (!cropRect || !image || cropRect.w < 4 || cropRect.h < 4) {
      setCropRect(null);
      return;
    }
    // Whole pixels, and inside the picture.
    //
    // The rectangle is in canvas coordinates derived from pointer positions
    // scaled by the element's own size, so on any display running above
    // 100% its edges are fractional — and a fractional source rectangle
    // makes `drawImage` resample rather than cut, which is why a crop came
    // back slightly softer than the screenshot it came from.
    const x = Math.max(0, Math.round(cropRect.x));
    const y = Math.max(0, Math.round(cropRect.y));
    const w = Math.min(Math.round(cropRect.w), image.width - x);
    const h = Math.min(Math.round(cropRect.h), image.height - y);
    if (w < 1 || h < 1) {
      setCropRect(null);
      return;
    }

    const cropped = document.createElement("canvas");
    cropped.width = w;
    cropped.height = h;
    const ctx = cropped.getContext("2d");
    if (ctx) {
      ctx.drawImage(image, x, y, w, h, 0, 0, w, h);
      const next = new Image();
      next.onload = () => {
        setImage(next);
        // Annotations move with the picture rather than being thrown away.
        // Drawing first and cropping to the part that matters afterwards is
        // an ordinary way to work, and this used to answer it by silently
        // deleting every arrow, box and caption — with nothing to undo,
        // since `undo` pops the very list that was just emptied. Anything
        // that was outside the crop simply lands outside the new canvas.
        setOps((prev) =>
          prev.map((op) => ({
            ...op,
            points: op.points.map((p) => ({ x: p.x - x, y: p.y - y })),
          })),
        );
        setCropRect(null);
        setTool("select");
      };
      next.src = cropped.toDataURL("image/png");
    }
  }

  // Flattens the base image + every annotation into one canvas — used by
  // both Save and Copy so neither has to duplicate the drawing logic.
  function flatten(): string | null {
    const base = baseCanvasRef.current;
    if (!base) return null;
    const merged = document.createElement("canvas");
    merged.width = base.width;
    merged.height = base.height;
    const ctx = merged.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(base, 0, 0);
    for (const op of ops) drawOp(ctx, op);
    return merged.toDataURL("image/png");
  }

  async function handleSave() {
    const dataUrl = flatten();
    if (!dataUrl) return;
    // `null` for a failed write, which used to pass without a word.
    const didSave = await saveScreenshot(dataUrl).catch(() => null);
    if (didSave === null) flashSavedMessage(t("Couldn’t save the screenshot"), 3000);
    else if (didSave) flashSavedMessage(t("Saved"), 2000);
    else setSavedMessage(null);
  }

  async function handleCopy() {
    const dataUrl = flatten();
    if (!dataUrl) return;
    try {
      const blob = await (await fetch(dataUrl)).blob();
      // Clipboard image writes are a standard Web API — no Tauri/Rust
      // plumbing needed, since the annotated image already exists as a
      // canvas right here. Requires a secure context + user gesture, both
      // satisfied by this being a direct click handler in the app's own
      // chrome-adjacent document.
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      flashSavedMessage(t("Copied"), 2000);
    } catch {
      flashSavedMessage(t("Copy failed – clipboard access may be blocked"), 3000);
    }
  }

  return (
    <div className={styles.page}>
      {dialogs.dialog}
      <div className={styles.toolbar}>
        <div className={styles.toolGroup}>
          <button
            className={styles.toolButton}
            data-active={tool === "select"}
            title={t("Select")}
            onClick={() => setTool("select")}
          >
            <MousePointer2 size={15} strokeWidth={2.25} />
          </button>
          <button
            className={styles.toolButton}
            data-active={tool === "crop"}
            title={t("Crop")}
            onClick={() => setTool("crop")}
          >
            <Crop size={15} strokeWidth={2.25} />
          </button>
          <button
            className={styles.toolButton}
            data-active={tool === "rect"}
            title={t("Rectangle")}
            onClick={() => setTool("rect")}
          >
            <Square size={15} strokeWidth={2.25} />
          </button>
          <button
            className={styles.toolButton}
            data-active={tool === "arrow"}
            title={t("Arrow")}
            onClick={() => setTool("arrow")}
          >
            <MoveUpRight size={15} strokeWidth={2.25} />
          </button>
          <button
            className={styles.toolButton}
            data-active={tool === "pen"}
            title={t("Pen")}
            onClick={() => setTool("pen")}
          >
            <Pencil size={15} strokeWidth={2.25} />
          </button>
          <button
            className={styles.toolButton}
            data-active={tool === "text"}
            title={t("Text")}
            onClick={() => setTool("text")}
          >
            <Type size={15} strokeWidth={2.25} />
          </button>
        </div>

        <div className={styles.toolGroup}>
          {COLORS.map((c) => (
            <button
              key={c}
              className={styles.swatch}
              data-active={color === c}
              style={{ background: c }}
              title={c}
              onClick={() => setColor(c)}
            />
          ))}
        </div>

        <div className={styles.toolGroup}>
          <button className={styles.toolButton} title={t("Undo")} onClick={undo} disabled={ops.length === 0}>
            <Undo2 size={15} strokeWidth={2.25} />
          </button>
          {tool === "crop" && cropRect && (
            <button className={styles.applyCropButton} onClick={applyCrop}>
              {t("Apply crop")}
            </button>
          )}
        </div>

        <div className={styles.spacer} />
        {savedMessage && <span className={styles.status}>{savedMessage}</span>}
        <div className={styles.toolGroup}>
          <button className={styles.actionButton} onClick={() => void handleCopy()} disabled={!image}>
            <Copy size={14} strokeWidth={2.25} />
            {t("Copy")}
          </button>
          <button className={styles.actionButtonPrimary} onClick={() => void handleSave()} disabled={!image}>
            <Save size={14} strokeWidth={2.25} />
            {t("Save As…")}
          </button>
        </div>
      </div>

      <div className={styles.canvasArea}>
        {loaded && !image && (
          <div className={styles.empty}>{t("No screenshot to show – take one from the \"…\" menu.")}</div>
        )}
        {image && (
          <div className={styles.canvasStack}>
            <canvas ref={baseCanvasRef} className={styles.canvas} />
            <canvas
              ref={overlayCanvasRef}
              className={styles.canvas}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerLeave={handlePointerUp}
            />
          </div>
        )}
      </div>
    </div>
  );
}
