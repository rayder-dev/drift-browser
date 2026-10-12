import { PointerEvent as ReactPointerEvent } from "react";
import { GripVertical, X } from "lucide-react";
import { TabInfo } from "../../lib/tauriApi";
import { Favicon } from "../TabCard/Favicon";
import styles from "./SplitPaneHeader.module.css";
import { t, tabTitle } from "../../i18n";

interface SplitPaneHeaderProps {
  tab: TabInfo;
  paneIndex: number;
  onDragStart: (paneIndex: number) => void;
  onUnassign: (paneIndex: number) => void;
}

// The drag handle for moving/swapping an occupied pane's tab into another
// pane (see lib/splitView.ts's contentRectFor — the native content webview
// is inset to leave exactly this much room at the top of the pane). Plain
// chrome, not an overlay-webview trick: nothing else is positioned over this
// strip.
//
// Uses Pointer Events, not native HTML5 drag-and-drop: a real OS-level
// drag (DoDragDrop on Windows) turned out to sometimes not terminate
// cleanly across this app's multiple native webviews, which left the whole
// OS's input seemingly captured — no other window could be focused until
// the stuck drag was somehow resolved. App.tsx tracks the actual "which
// pane is the pointer over" and drop logic globally via window-level
// pointermove/pointerup once a drag starts here, so this component only
// needs to report the *start*.
export function SplitPaneHeader({ tab, paneIndex, onDragStart, onUnassign }: SplitPaneHeaderProps) {
  function handlePointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("[data-no-drag]")) return;
    onDragStart(paneIndex);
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
