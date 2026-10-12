import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Minus, Square, X } from "lucide-react";
import { closeWindow, minimizeWindow, toggleMaximizeWindow } from "../../lib/tauriApi";
import styles from "./WindowControls.module.css";
import { t } from "../../i18n";

interface WindowControlButtonsProps {
  /** Puts close first and minimize last, mirroring the usual left-to-right
   * order. Used by the vertical tab list, where the controls sit at the top
   * of a left-hand sidebar rather than at the right end of a titlebar — the
   * titlebar order reads wrong there, since close ends up buried in the
   * middle of the sidebar instead of at its outer edge. */
  closeFirst?: boolean;
}

// The minimize/maximize/close buttons themselves, split out of
// WindowControls.tsx so VerticalTabList.tsx can render the exact same
// buttons at the top of the sidebar in vertical mode (where WindowControls
// itself renders nothing — see that file's doc comment).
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

  // All four glyphs share one size/strokeWidth — they used to be 14px for
  // minimize/close but 12px for maximize/restore, which read as a stray
  // mismatch sitting in the middle of an otherwise-identical row of
  // buttons rather than a deliberate optical adjustment.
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
        // `Copy`'s two overlapping rounded rectangles match the
        // conventional "restore down" glyph (Windows/most title bars) —
        // `SquareEqual` (a square with an "=" inside) doesn't read as
        // "restore" to anyone, it reads as a square with an equals sign.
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
