import { ReactNode, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { MODAL_LAYER } from "./modalLayers";
import styles from "./ModalShell.module.css";
import { t } from "../../i18n";

/** Elements that can hold focus. Used to find the trap's boundaries; the
 * `:not([disabled])` / `[tabindex="-1"]` filtering matters because a
 * disabled or programmatically-focusable control must not become the wrap
 * point. */
const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
]
  // Explicitly-hidden nodes are excluded in the selector rather than by
  // measuring layout afterwards: `offsetParent` is null for any
  // `position: fixed` subtree (which is exactly what a modal is), so
  // filtering on it silently emptied the list and collapsed the trap.
  .map((sel) => `${sel}:not([hidden]):not([aria-hidden="true"])`)
  .join(",");

export interface ModalShellProps {
  open: boolean;
  onClose: () => void;
  /** Accessible name for the dialog. */
  label: string;
  children: ReactNode;
  /** Stacking order. Modals that can legitimately be open at the same time
   * must differ here, or which one is on top comes down to DOM order — see
   * `MODAL_LAYER`. */
  layer?: number;
  className?: string;
}

/** Full-window modal with the focus behaviour a dialog is required to have:
 * focus moves into it on open, Tab and Shift+Tab cycle within it, Escape
 * closes it, and focus returns to whatever opened it on close.
 *
 * None of that existed before — a repo-wide search for focus restoration
 * found nothing, so Tab walked straight out of an open dialog into the
 * chrome behind it, and closing a dialog dropped focus back to `<body>`,
 * losing a keyboard user's place entirely. Centralising it here means every
 * modal gets the same behaviour rather than each re-implementing a subset.
 */
export function ModalShell({
  open,
  onClose,
  label,
  children,
  layer = MODAL_LAYER.settings,
  className,
}: ModalShellProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  // Captured at open time so focus can be handed back to the exact control
  // that raised the dialog.
  const restoreRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    restoreRef.current = document.activeElement as HTMLElement | null;

    // Prefer the first genuinely interactive control; fall back to the
    // panel itself (which is `tabIndex={-1}`) so focus is never left
    // outside the dialog even when it has no controls yet.
    const panel = panelRef.current;
    const first = panel?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? panel)?.focus();

    return () => {
      // `isConnected` guards the case where the trigger itself was removed
      // while the dialog was open (e.g. closing the tab it belonged to).
      const target = restoreRef.current;
      if (target?.isConnected) target.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;

    function onKeyDown(e: KeyboardEvent) {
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
        // Nothing to cycle between — keep focus on the panel rather than
        // letting Tab escape into the page behind.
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
        // Focus already escaped (a click landed outside, say) — pull it back.
        e.preventDefault();
        first.focus();
      }
    }

    // Capture phase so the dialog sees Escape/Tab before the app-wide
    // shortcut listener in useGlobalShortcuts does.
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div className={styles.overlay} style={{ zIndex: layer }}>
      {/* The dimmed backdrop is a real button rather than a click handler on
          a div: it is a genuine control ("dismiss this dialog"), and as a
          button it is announced and operable instead of being a silent
          click target only a mouse could use. */}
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
