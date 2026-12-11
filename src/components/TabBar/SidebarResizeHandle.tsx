import { PointerEvent as ReactPointerEvent, useEffect, useRef } from "react";
import { t } from "../../i18n";
import styles from "./SidebarResizeHandle.module.css";

export const SIDEBAR_MIN_WIDTH = 160;
export const SIDEBAR_MAX_WIDTH = 480;

const clampWidth = (px: number) => Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(px)));

const FOLD_BELOW_PX = 112;
const UNFOLD_ABOVE_PX = 136;

export function sidebarStateFor(x: number, folded: boolean): { width: number; collapsed: boolean } {
  if (folded) {
    return x >= UNFOLD_ABOVE_PX ? { width: clampWidth(x), collapsed: false } : { width: SIDEBAR_MIN_WIDTH, collapsed: true };
  }
  return x < FOLD_BELOW_PX ? { width: SIDEBAR_MIN_WIDTH, collapsed: true } : { width: clampWidth(x), collapsed: false };
}

export function SidebarResizeHandle({
  width,
  collapsed,
  inset,
  onResize,
}: {
  width: number;
  collapsed: boolean;
  inset: number;
  onResize: (next: { width: number; collapsed: boolean }) => void;
}) {
  const stop = useRef<(() => void) | null>(null);
  const onResizeRef = useRef(onResize);
  useEffect(() => {
    onResizeRef.current = onResize;
  });
  useEffect(() => () => stop.current?.(), []);

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    stop.current?.();
    let asked = { width, collapsed };
    const target = e.currentTarget;
    const pointerId = e.pointerId;
    try {
      target.setPointerCapture(pointerId);
    } catch {
      void 0;
    }

    const move = (ev: PointerEvent) => {
      const next = sidebarStateFor(ev.clientX, asked.collapsed);
      if (next.width !== asked.width || next.collapsed !== asked.collapsed) {
        asked = next;
        onResizeRef.current(next);
      }
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId);
      stop.current = null;
      onResizeRef.current(asked);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    stop.current = end;
  }

  return (
    <div
      className={styles.handle}
      style={{ left: inset - 8, transition: collapsed ? "left 160ms cubic-bezier(0.33, 1, 0.68, 1)" : undefined }}
      role="separator"
      aria-orientation="vertical"
      aria-label={t("Resize the tab list")}
      aria-valuemin={SIDEBAR_MIN_WIDTH}
      aria-valuemax={SIDEBAR_MAX_WIDTH}
      aria-valuenow={width}
      onPointerDown={onPointerDown}
      onDoubleClick={() => onResize({ width: SIDEBAR_MIN_WIDTH, collapsed: false })}
    />
  );
}
