import { useLayoutEffect, useRef } from "react";
import { CustomColors, ThemeSelection } from "../../lib/theme";
import { hideOverlay, resizeOverlay } from "../../lib/ipcApi";
import { ThemePicker } from "../../components/ThemeSwitcher/ThemePicker";
import styles from "../../components/ThemeSwitcher/ThemeSwitcher.module.css";

export interface ThemeMenuProps {
  selection: ThemeSelection;
  setSelection: (next: ThemeSelection) => void;
  customColors: CustomColors;
  setCustomColors: (next: Partial<CustomColors>) => void;
  ownColors?: CustomColors;
}

export function ThemeMenuPanel({ selection, setSelection, customColors, setCustomColors, ownColors }: ThemeMenuProps) {
  const rootRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const fit = () => void resizeOverlay(window.innerWidth, Math.ceil(el.scrollHeight));
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={rootRef}
      className={styles.menu}
      style={{ position: "static", inset: "auto", width: "100%", height: "auto", overflow: "visible", padding: 10 }}
    >
      <ThemePicker
        selection={selection}
        setSelection={setSelection}
        customColors={customColors}
        setCustomColors={setCustomColors}
        ownColors={ownColors}
        onPicked={() => void hideOverlay()}
      />
    </div>
  );
}
