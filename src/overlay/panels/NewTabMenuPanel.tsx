import { Plus, VenetianMask } from "lucide-react";
import type { ReactNode } from "react";
import { emitTo } from "@ipc/event";
import { hideOverlay } from "../../lib/ipcApi";
import styles from "../../components/Toolbar/OverflowMenu.module.css";
import { t } from "../../i18n";
import { windowLabel } from "../../lib/windowLabel";

export function NewTabMenuPanel() {
  function open(incognito: boolean) {
    void hideOverlay();
    void emitTo(windowLabel(), "open-new-tab", incognito ? { incognito: true } : {});
  }

  const item = (label: string, icon: ReactNode, incognito: boolean) => (
    <button
      className={styles.item}
      role="menuitem"
      onMouseDown={(e) => {
        e.preventDefault();
        if (e.button === 0) open(incognito);
      }}
    >
      {icon}
      {label}
    </button>
  );

  return (
    <div className={styles.menu} role="menu" style={{ position: "static", inset: "auto", width: "100%", height: "auto" }}>
      {item(t("New tab"), <Plus size={14} strokeWidth={2.25} />, false)}
      {item(t("New incognito tab"), <VenetianMask size={14} strokeWidth={2.25} />, true)}
    </div>
  );
}
