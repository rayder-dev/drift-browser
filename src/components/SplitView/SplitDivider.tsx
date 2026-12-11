import { CSSProperties, PointerEvent as ReactPointerEvent, useEffect, useRef } from "react";
import { DividerSpec } from "../../lib/splitView";
import styles from "./SplitDivider.module.css";

interface SplitDividerProps {
  spec: DividerSpec;
  value: number;
  contentWidth: number;
  contentHeight: number;
  onChange: (value: number) => void;
  onDragChange?: (active: boolean) => void;
}

const HIT_SIZE_PX = 8;

export function SplitDivider({ spec, value, contentWidth, contentHeight, onChange, onDragChange }: SplitDividerProps) {
  const onDragChangeRef = useRef(onDragChange);
  onDragChangeRef.current = onDragChange;
  const activeDragRef = useRef<{ move: (ev: PointerEvent) => void; up: () => void } | null>(null);
  useEffect(() => {
    return () => {
      activeDragRef.current?.up();
    };
  }, []);

  function handlePointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);

    function handleMove(ev: PointerEvent) {
      if (ev.buttons === 0) {
        handleUp();
        return;
      }
      const rect = el.offsetParent?.getBoundingClientRect();
      if (!rect) return;
      const frac =
        spec.orientation === "v"
          ? (ev.clientX - rect.left) / contentWidth
          : (ev.clientY - rect.top) / contentHeight;
      onChange(Math.min(spec.max, Math.max(spec.min, frac)));
    }
    function handleUp() {
      window.removeEventListener("pointerrawupdate", handleMove as EventListener);
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
      window.removeEventListener("blur", handleUp);
      activeDragRef.current = null;
      onDragChangeRef.current?.(false);
    }
    activeDragRef.current = { move: handleMove, up: handleUp };
    onDragChangeRef.current?.(true);
    window.addEventListener("pointerrawupdate", handleMove as EventListener);
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleUp);
    window.addEventListener("blur", handleUp);
  }

  const style: CSSProperties =
    spec.orientation === "v"
      ? {
          left: value * contentWidth - HIT_SIZE_PX / 2,
          top: spec.rangeStart * contentHeight,
          width: HIT_SIZE_PX,
          height: (spec.rangeEnd - spec.rangeStart) * contentHeight,
          cursor: "col-resize",
        }
      : {
          top: value * contentHeight - HIT_SIZE_PX / 2,
          left: spec.rangeStart * contentWidth,
          height: HIT_SIZE_PX,
          width: (spec.rangeEnd - spec.rangeStart) * contentWidth,
          cursor: "row-resize",
        };

  return (
    <div className={styles.divider} style={style} onPointerDown={handlePointerDown}>
      <div className={spec.orientation === "v" ? styles.lineV : styles.lineH} />
    </div>
  );
}
