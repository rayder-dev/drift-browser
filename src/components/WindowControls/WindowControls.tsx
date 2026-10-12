import { TabBar } from "../TabBar/TabBar";
import { useTabSystem } from "../../state/useTabSystem";
import { useDragRegionArmed } from "../../lib/dragRegionReady";
import { WindowControlButtons } from "./WindowControlButtons";
import styles from "./WindowControls.module.css";

// In horizontal mode this is the titlebar row: tabs (draggable region) on
// the left, minimize/maximize/close on the right. In vertical mode there's
// nothing to put here — tabs live in VerticalTabList's own strip instead —
// so this renders nothing at all rather than an empty 44px bar; the same
// WindowControlButtons instead render at the top of VerticalTabList
// (App.tsx), reclaiming the titlebar row's height for content (see
// chromeHeightFor in lib/chromeMetrics.ts and layout_metrics in
// src-tauri/src/state/browser_state.rs, which both drop TITLEBAR_HEIGHT in
// vertical mode to match).
export function WindowControls() {
  const { settings } = useTabSystem();
  // See useDragRegionArmed's doc comment: not a drag region for its first
  // instant on screen, so a stray mousedown during the window's launch
  // transition can't hand the whole window off to the OS's modal move loop
  // and freeze every button in the chrome behind it.
  const dragArmed = useDragRegionArmed();
  if (settings.tabLayout === "vertical") return null;

  return (
    <div className={styles.titleBar}>
      {/* The strip is only as wide as its tabs; the empty titlebar beside it
          is this element, and a link let go there opens in a new tab, as in
          Chrome (hooks/useChromeDrop.ts). */}
      <div
        className={styles.dragRegion}
        data-tauri-drag-region={dragArmed || undefined}
        data-drop-target="strip"
      >
        <TabBar />
      </div>
      <WindowControlButtons />
    </div>
  );
}
