import { FormEvent, ReactNode, useCallback, useRef, useState } from "react";
import { ModalShell } from "./ModalShell";
import styles from "./Dialogs.module.css";
import { t } from "../../i18n";

type Pending =
  | { kind: "confirm"; message: string; confirmLabel: string; resolve: (value: boolean) => void }
  | { kind: "prompt"; message: string; initial: string; resolve: (value: string | null) => void };

/** `confirm()` and `prompt()` drawn by the page itself.
 *
 * The native ones are WebView2's own dialogs: titled with the app's internal
 * origin ("tauri.localhost says") and drawn in the system's style rather than
 * the browser's — the reason the tab strip renames groups in place
 * (GroupHeader). Same promise-shaped call, so a caller only adds `await`;
 * render `dialog` once anywhere in the page. */
export function useDialogs(): {
  confirm: (message: string, confirmLabel?: string) => Promise<boolean>;
  prompt: (message: string, initial?: string) => Promise<string | null>;
  dialog: ReactNode;
} {
  const [pending, setPending] = useState<Pending | null>(null);
  const [draft, setDraft] = useState("");
  // The one in front, so a second request settles the first rather than
  // leaving its promise hanging for good.
  const pendingRef = useRef<Pending | null>(null);

  const open = useCallback((next: Pending) => {
    const previous = pendingRef.current;
    if (previous) {
      if (previous.kind === "confirm") previous.resolve(false);
      else previous.resolve(null);
    }
    pendingRef.current = next;
    setPending(next);
  }, []);

  const confirm = useCallback(
    (message: string, confirmLabel?: string) =>
      new Promise<boolean>((resolve) =>
        open({ kind: "confirm", message, confirmLabel: confirmLabel ?? t("OK"), resolve }),
      ),
    [open],
  );

  const prompt = useCallback(
    (message: string, initial = "") =>
      new Promise<string | null>((resolve) => {
        setDraft(initial);
        open({ kind: "prompt", message, initial, resolve });
      }),
    [open],
  );

  const settle = useCallback((accepted: boolean, value?: string) => {
    const current = pendingRef.current;
    if (!current) return;
    pendingRef.current = null;
    setPending(null);
    if (current.kind === "confirm") current.resolve(accepted);
    else current.resolve(accepted ? (value ?? "") : null);
  }, []);

  const cancel = useCallback(() => settle(false), [settle]);

  function submit(e: FormEvent) {
    e.preventDefault();
    settle(true, draft);
  }

  const dialog = pending ? (
    <ModalShell open onClose={cancel} label={pending.message} className={styles.dialog}>
      <form onSubmit={submit}>
        <p className={styles.message}>{pending.message}</p>
        {pending.kind === "prompt" && (
          <input
            className={styles.input}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            spellCheck={false}
            aria-label={pending.message}
          />
        )}
        <div className={styles.actions}>
          <button type="button" className={styles.button} onClick={cancel}>
            {t("Cancel")}
          </button>
          <button type="submit" className={`${styles.button} ${styles.primary}`}>
            {pending.kind === "confirm" ? pending.confirmLabel : t("OK")}
          </button>
        </div>
      </form>
    </ModalShell>
  ) : null;

  return { confirm, prompt, dialog };
}
