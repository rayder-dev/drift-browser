import { ReactNode, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@ipc/core";
import { getCurrentWebview } from "@ipc/webview";
import { MODAL_LAYER } from "./modalLayers";
import styles from "./ModalShell.module.css";
import { t } from "../../i18n";

const openDialogs: { seq: number }[] = [];
let nextDialogSeq = 0;

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
]
  .map((sel) => `${sel}:not([hidden]):not([aria-hidden="true"])`)
  .join(",");

export interface ModalShellProps {
  open: boolean;
  onClose: () => void;
  label: string;
  children: ReactNode;
  layer?: number;
  className?: string;
}

export function ModalShell({
  open,
  onClose,
  label,
  children,
  layer = MODAL_LAYER.settings,
  className,
}: ModalShellProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    restoreRef.current = document.activeElement as HTMLElement | null;
    const fromPage = !document.hasFocus();

    const panel = panelRef.current;
    const first = panel?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? panel)?.focus();
    void getCurrentWebview()
      .setFocus()
      .catch(() => {});

    return () => {
      if (fromPage) {
        void invoke("focus_page").catch(() => {});
        return;
      }
      const target = restoreRef.current;
      if (target?.isConnected) target.focus();
    };
  }, [open]);

  const tokenRef = useRef<{ seq: number }>({ seq: 0 });
  if (open && tokenRef.current.seq === 0) tokenRef.current.seq = ++nextDialogSeq;
  useEffect(() => {
    if (!open) return;
    const token = tokenRef.current;
    openDialogs.push(token);
    return () => {
      token.seq = 0;
      const at = openDialogs.indexOf(token);
      if (at >= 0) openDialogs.splice(at, 1);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;

    function onKeyDown(e: KeyboardEvent) {
      if (openDialogs.some((other) => other.seq > tokenRef.current.seq)) return;
      if (e.isComposing) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== "Tab") return;

      const panel = panelRef.current;
      if (!panel) return;
      const focusable = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (focusable.length === 0) {
        e.preventDefault();
        panel.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement as HTMLElement | null;

      if (e.shiftKey && (active === first || active === panel)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      } else if (active && !panel.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    }

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div className={styles.overlay} style={{ zIndex: layer }}>
      <button
        type="button"
        className={styles.backdrop}
        aria-label={t("Close {0}", { 0: label })}
        tabIndex={-1}
        onClick={onClose}
      />
      <div
        ref={panelRef}
        className={className ? `${styles.panel} ${className}` : styles.panel}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
