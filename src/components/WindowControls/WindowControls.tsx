import { TabBar } from "../TabBar/TabBar";
import { useTabSystem } from "../../state/useTabSystem";
import { useDragRegionArmed } from "../../lib/dragRegionReady";
import { WindowControlButtons } from "./WindowControlButtons";
import styles from "./WindowControls.module.css";

export function WindowControls() {
  const { settings } = useTabSystem();
  const dragArmed = useDragRegionArmed();
  if (settings.tabLayout === "vertical") return null;

  return (
    <div className={styles.titleBar}>
      <div
        className={styles.dragRegion}
        data-drag-region={dragArmed || undefined}
        data-drop-target="strip"
      >
        <TabBar />
      </div>
      <WindowControlButtons />
    </div>
  );
}
