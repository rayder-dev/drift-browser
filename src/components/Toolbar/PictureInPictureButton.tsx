import { PictureInPicture2 } from "lucide-react";
import { requestPictureInPicture } from "../../lib/tauriApi";
import styles from "./Toolbar.module.css";
import { t } from "../../i18n";

interface PictureInPictureButtonProps {
  activeTabId: string | null;
}

// Pops the active tab's playing (or first available) <video> into a native
// floating Picture-in-Picture window — see src-tauri/src/commands/media.rs.
export function PictureInPictureButton({ activeTabId }: PictureInPictureButtonProps) {
  return (
    <button
      className={styles.navButton}
      title={t("Picture-in-picture")}
      disabled={!activeTabId}
      onClick={() => {
        if (activeTabId) void requestPictureInPicture(activeTabId);
      }}
    >
      <PictureInPicture2 size={15} strokeWidth={2.25} />
    </button>
  );
}
