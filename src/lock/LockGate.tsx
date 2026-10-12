import { FormEvent, ReactNode, useEffect, useRef, useState } from "react";
import { Lock } from "lucide-react";
import { AppLockStatus, getAppLockStatus, signalChromeReady, unlockApp } from "../lib/tauriApi";
import { isMainWindow } from "../lib/windowLabel";
import styles from "./LockGate.module.css";
import { t } from "../i18n";

/**
 * Holds the whole browser back behind the launch password (see
 * src-tauri/src/app_lock.rs).
 *
 * Wrapped around everything that would otherwise start work: while the lock is
 * closed `children` are not rendered at all, so no tab is created and no saved
 * session is restored – nothing a person was reading is drawn behind the
 * prompt, and nothing loads in the background either. Only the first window
 * asks; a window made by dragging a tab out exists only after it was opened.
 */
export function LockGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AppLockStatus | null>(() =>
    isMainWindow() ? null : { enabled: false, unlocked: true },
  );

  useEffect(() => {
    if (!isMainWindow()) return;
    getAppLockStatus()
      .then(setStatus)
      // If the answer cannot be had, the lock cannot be enforced either way;
      // an unreadable status must not leave an empty window.
      .catch(() => setStatus({ enabled: false, unlocked: true }));
  }, []);

  if (status === null) return null;
  if (status.enabled && !status.unlocked) {
    return <LockScreen onUnlocked={() => setStatus({ enabled: true, unlocked: true })} />;
  }
  return <>{children}</>;
}

function LockScreen({ onUnlocked }: { onUnlocked: () => void }) {
  const [password, setPassword] = useState("");
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // The window stays hidden until the chrome says it has painted; the prompt
  // is all there is to paint until the password is typed.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        void signalChromeReady();
        inputRef.current?.focus();
      });
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || password.length === 0) return;
    setBusy(true);
    setWrong(false);
    try {
      if (await unlockApp(password)) {
        onUnlocked();
        return;
      }
      setWrong(true);
      setPassword("");
    } catch {
      setWrong(true);
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  }

  return (
    <div className={styles.screen}>
      <form className={styles.card} onSubmit={(e) => void submit(e)}>
        <div className={styles.mark} aria-hidden="true">
          <Lock size={22} strokeWidth={2.25} />
        </div>
        <h1 className={styles.title}>{t("Drift is locked")}</h1>
        <p className={styles.hint}>{t("Enter your password to continue.")}</p>
        <input
          ref={inputRef}
          className={styles.input}
          type="password"
          autoComplete="current-password"
          placeholder={t("Password")}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          aria-invalid={wrong || undefined}
        />
        <div className={styles.error} role="alert">
          {wrong ? t("Wrong password.") : " "}
        </div>
        <button className={styles.button} type="submit" disabled={busy || password.length === 0}>
          {busy ? t("Checking…") : t("Unlock")}
        </button>
      </form>
    </div>
  );
}
