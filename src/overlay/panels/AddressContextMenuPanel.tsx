import { ArrowRight, ClipboardPaste, Copy, Scissors, TextSelect } from "lucide-react";
import type { ReactNode } from "react";
import { emitTo } from "@tauri-apps/api/event";
import { hideOverlay } from "../../lib/tauriApi";
import styles from "../../components/Toolbar/OverflowMenu.module.css";

import { t } from "../../i18n";
import { windowLabel } from "../../lib/windowLabel";

/** What the address bar knew when it was right-clicked. */
export interface AddressContextPayload {
  /** The selected part of the box, empty when nothing is selected. */
  selection: string;
  /** What is on the clipboard, null when it holds no text. */
  clipboard: string | null;
  /** Whether the clipboard text reads as an address rather than a search. */
  clipboardIsUrl: boolean;
}

export type AddressContextAction = "cut" | "copy" | "paste" | "paste-and-go" | "select-all";

/**
 * The address bar's right-click menu: the usual editing items plus "Paste
 * and go". The engine's own menu for a text field cannot be given that
 * item, and is drawn in another browser's style besides.
 *
 * Items act on mouse down, as the suggestions do: the box loses focus the
 * moment the press lands here. Copying happens in this panel because a
 * clipboard write needs the press that asked for it.
 */
export function AddressContextMenuPanel({ payload }: { payload: AddressContextPayload }) {
  function act(action: AddressContextAction) {
    if ((action === "cut" || action === "copy") && payload.selection) {
      void navigator.clipboard.writeText(payload.selection).catch(() => {});
    }
    void hideOverlay();
    void emitTo(windowLabel(), "address-context-action", { action });
  }

  const item = (action: AddressContextAction, label: string, icon: ReactNode, enabled: boolean) => (
    <button
      className={styles.item}
      role="menuitem"
      disabled={!enabled}
      style={enabled ? undefined : { opacity: 0.45, cursor: "default" }}
      onMouseDown={(e) => {
        e.preventDefault();
        if (enabled && e.button === 0) act(action);
      }}
    >
      {icon}
      {label}
    </button>
  );

  const hasSelection = payload.selection.length > 0;
  const canPaste = Boolean(payload.clipboard?.trim());
  return (
    <div className={styles.menu} role="menu" style={{ position: "static", inset: "auto", width: "100%", height: "auto" }}>
      {item("cut", t("Cut"), <Scissors size={14} strokeWidth={2.25} />, hasSelection)}
      {item("copy", t("Copy"), <Copy size={14} strokeWidth={2.25} />, hasSelection)}
      {item("paste", t("Paste"), <ClipboardPaste size={14} strokeWidth={2.25} />, canPaste)}
      {item(
        "paste-and-go",
        payload.clipboardIsUrl ? t("Paste and go") : t("Paste and search"),
        <ArrowRight size={14} strokeWidth={2.25} />,
        canPaste,
      )}
      <div className={styles.divider} />
      {item("select-all", t("Select all"), <TextSelect size={14} strokeWidth={2.25} />, true)}
    </div>
  );
}
