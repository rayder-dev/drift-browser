import { PointerEvent as ReactPointerEvent, useEffect, useRef } from "react";
import { GripVertical, X } from "lucide-react";
import { TabInfo } from "../../lib/ipcApi";
import { Favicon } from "../TabCard/Favicon";
import styles from "./SplitPaneHeader.module.css";
import { t, tabTitle } from "../../i18n";

interface SplitPaneHeaderProps {
  tab: TabInfo;
  paneIndex: number;
  onDragStart: (paneIndex: number) => void;
  onSelect: (paneIndex: number) => void;
  onUnassign: (paneIndex: number) => void;
}

const DRAG_THRESHOLD_PX = 2;

export function SplitPaneHeader({ tab, paneIndex, onDragStart, onSelect, onUnassign }: SplitPaneHeaderProps) {
  const cleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanup.current?.(), []);

  function handlePointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("[data-no-drag]")) return;
    const startX = e.clientX;
    const startY = e.clientY;
    cleanup.current?.();
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", stop);
      cleanup.current = null;
    };
    const move = (ev: PointerEvent) => {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD_PX) return;
      stop();
      onDragStart(paneIndex);
    };
    const up = () => {
      stop();
      onSelect(paneIndex);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", stop);
    cleanup.current = stop;
  }

  return (
    <div className={styles.header} onPointerDown={handlePointerDown} title={tab.title || t("New Tab")}>
      <GripVertical size={12} strokeWidth={2.25} className={styles.grip} />
      <Favicon url={tab.url} size={13} incognito={tab.incognito} />
      <span className={styles.label}>{tabTitle(tab) || t("New Tab")}</span>
      <button
        type="button"
        className={styles.unassign}
        data-no-drag
        title={t("Remove from split")}
        aria-label={t("Remove {0} from split view", { 0: tabTitle(tab) || t("New Tab") })}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onUnassign(paneIndex);
        }}
      >
        <X size={12} strokeWidth={2.5} />
      </button>
    </div>
  );
}
