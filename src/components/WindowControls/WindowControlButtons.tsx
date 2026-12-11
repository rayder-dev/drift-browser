import { useEffect, useState } from "react";
import { getCurrentWindow } from "@ipc/window";
import { Copy, Minus, Square, X } from "lucide-react";
import { closeWindow, minimizeWindow, toggleMaximizeWindow } from "../../lib/ipcApi";
import styles from "./WindowControls.module.css";
import { t } from "../../i18n";

interface WindowControlButtonsProps {
  closeFirst?: boolean;
}

export function WindowControlButtons({ closeFirst = false }: WindowControlButtonsProps) {
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    const appWindow = getCurrentWindow();
    void appWindow.isMaximized().then(setIsMaximized);
    const unlisten = appWindow.onResized(() => {
      void appWindow.isMaximized().then(setIsMaximized);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  const ICON_SIZE = 13;
  const ICON_STROKE = 2;

  const minimize = (
    <button key="minimize" className={styles.button} onClick={() => void minimizeWindow()} title={t("Minimize")}>
      <Minus size={ICON_SIZE} strokeWidth={ICON_STROKE} />
    </button>
  );
  const maximize = (
    <button
      key="maximize"
      className={styles.button}
      onClick={() => void toggleMaximizeWindow()}
      title={isMaximized ? t("Restore down") : t("Maximize")}
    >
      {isMaximized ? (
        <Copy size={ICON_SIZE} strokeWidth={ICON_STROKE} />
      ) : (
        <Square size={ICON_SIZE} strokeWidth={ICON_STROKE} />
      )}
    </button>
  );
  const close = (
    <button
      key="close"
      className={`${styles.button} ${styles.closeButton}`}
      onClick={() => void closeWindow()}
      title={t("Close")}
    >
      <X size={ICON_SIZE} strokeWidth={ICON_STROKE} />
    </button>
  );

  return (
    <div className={styles.controls}>
      {closeFirst ? [close, maximize, minimize] : [minimize, maximize, close]}
    </div>
  );
}
