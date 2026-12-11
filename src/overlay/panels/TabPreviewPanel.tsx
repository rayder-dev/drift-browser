import { TabPreviewView } from "../../components/TabCard/TabPreview";
import type { TabInfo } from "../../lib/ipcApi";
import { releaseTabThrottle } from "../../lib/ipcApi";
import { useTabMemory } from "../../lib/memoryService";
import styles from "./TabPreviewPanel.module.css";

export interface TabPreviewPayload {
  tab: TabInfo;
  loading: boolean;
  thumbnailUrl: string | null;
  showUrl: boolean;
  showMemory: boolean;
  throttleLevel: number;
}

export function TabPreviewPanel({ payload }: { payload: TabPreviewPayload }) {
  const memory = useTabMemory(payload.tab.id, payload.showMemory);
  return (
    <div className={styles.frame}>
      <TabPreviewView
        tab={payload.tab}
        loading={payload.loading}
        visible={false}
        thumbnailUrl={payload.thumbnailUrl}
        showUrl={payload.showUrl}
        showMemory={payload.showMemory}
        memory={memory}
        throttleLevel={payload.throttleLevel}
        onResume={() => void releaseTabThrottle(payload.tab.id)}
      />
    </div>
  );
}
