import { emitTo } from "@tauri-apps/api/event";
import {
  Columns2,
  Grid2x2,
  LayoutGrid,
  LayoutPanelLeft,
  PanelsLeftBottom,
  Rows2,
} from "lucide-react";
import { hideOverlay } from "../../lib/tauriApi";
import { GridLayout } from "../../lib/splitView";
import styles from "../../components/Toolbar/OverflowMenu.module.css";
import { N_, t } from "../../i18n";
import { windowLabel } from "../../lib/windowLabel";

const OPTIONS: { layout: GridLayout; label: string; icon: typeof LayoutGrid }[] = [
  { layout: "1x1", label: N_("Single (off)"), icon: LayoutGrid },
  { layout: "2col", label: N_("Split – 2 columns"), icon: Columns2 },
  { layout: "2row", label: N_("Split – 2 rows"), icon: Rows2 },
  { layout: "2x2", label: N_("Split – 2×2 grid"), icon: Grid2x2 },
  { layout: "1+2", label: N_("Split – 1 large + 2"), icon: LayoutPanelLeft },
  { layout: "1+3", label: N_("Split – 1 large + 3"), icon: PanelsLeftBottom },
];

/** `current` marks the layout already in use — the menu said nothing about
 * which one that was. */
export function GridPickerPanel({ current }: { current?: GridLayout }) {
  return (
    <div
      className={styles.menu}
      role="menu"
      style={{ position: "static", inset: "auto", width: "100%", height: "100%" }}
    >
      {OPTIONS.map(({ layout, label, icon: Icon }) => (
        <button
          key={layout}
          className={styles.item}
          role="menuitemradio"
          aria-checked={layout === current}
          style={layout === current ? { color: "var(--accent)", fontWeight: 600 } : undefined}
          onClick={() => {
            void hideOverlay();
            void emitTo(windowLabel(), "set-grid-layout", layout);
          }}
        >
          <Icon size={14} strokeWidth={2.25} />
          {t(label)}
        </button>
      ))}
    </div>
  );
}
