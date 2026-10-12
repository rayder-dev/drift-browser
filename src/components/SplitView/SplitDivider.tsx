import { CSSProperties, PointerEvent as ReactPointerEvent, useEffect, useRef } from "react";
import { DividerSpec } from "../../lib/splitView";
import styles from "./SplitDivider.module.css";

interface SplitDividerProps {
  spec: DividerSpec;
  value: number;
  contentWidth: number;
  contentHeight: number;
  onChange: (value: number) => void;
}

const HIT_SIZE_PX = 8;

export function SplitDivider({ spec, value, contentWidth, contentHeight, onChange }: SplitDividerProps) {
  // The `window` listeners a drag registers below are normally cleaned up by
  // their own `handleUp`, on the pointerup that ends the gesture. But this
  // divider can be unmounted mid-drag — switching to a layout with fewer
  // dividers, or starting a tab drag, both remove it from the tree (see
  // App.tsx's `layout !== "1x1" && !draggedSource` guard) — and nothing
  // about that fires a pointerup. Without this effect's cleanup, the stale
  // `handleMove`/`handleUp` closures (holding this render's `spec`/
  // `contentWidth`/`contentHeight`/`onChange`) stayed registered on `window`
  // and kept calling `onChange` against a divider that no longer exists
  // until the same physical pointer was eventually released.
  const activeDragRef = useRef<{ move: (ev: PointerEvent) => void; up: () => void } | null>(null);
  useEffect(() => {
    return () => {
      const active = activeDragRef.current;
      if (!active) return;
      window.removeEventListener("pointermove", active.move);
      window.removeEventListener("pointerup", active.up);
      activeDragRef.current = null;
    };
  }, []);

  function handlePointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);

    function handleMove(ev: PointerEvent) {
      const rect = el.offsetParent?.getBoundingClientRect();
      if (!rect) return;
      const frac =
        spec.orientation === "v"
          ? (ev.clientX - rect.left) / contentWidth
          : (ev.clientY - rect.top) / contentHeight;
      onChange(Math.min(spec.max, Math.max(spec.min, frac)));
    }
    function handleUp() {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      activeDragRef.current = null;
    }
    activeDragRef.current = { move: handleMove, up: handleUp };
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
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
