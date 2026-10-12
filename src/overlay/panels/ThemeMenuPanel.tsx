import { useLayoutEffect, useRef } from "react";
import { CustomColors, ThemeSelection } from "../../lib/theme";
import { hideOverlay, resizeOverlay } from "../../lib/tauriApi";
import { ThemePicker } from "../../components/ThemeSwitcher/ThemePicker";
import styles from "../../components/ThemeSwitcher/ThemeSwitcher.module.css";

export interface ThemeMenuProps {
  selection: ThemeSelection;
  setSelection: (next: ThemeSelection) => void;
  customColors: CustomColors;
  setCustomColors: (next: Partial<CustomColors>) => void;
  ownColors?: CustomColors;
}

// Theme state is handed down from OverlayApp rather than obtained by calling
// `useTheme()` here. That hook *owns* the theme for its document — it writes
// localStorage, applies `data-theme`/the custom color variables, and
// broadcasts changes — and OverlayApp already holds one instance for this
// webview. A second instance created on every open of this menu was a
// second, unsynchronised owner: it started from the shared pre-migration
// storage key (i.e. usually stale), repainted the overlay document to that
// value, and announced it to the rest of the app. One document, one owner.
export function ThemeMenuPanel({ selection, setSelection, customColors, setCustomColors, ownColors }: ThemeMenuProps) {
  const rootRef = useRef<HTMLDivElement>(null);

  // The overlay is a native window sized before this renders. Folding "Your
  // own colours" open or shut changes how tall the menu is, so the window
  // follows the content rather than clipping it or leaving a blank band.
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
