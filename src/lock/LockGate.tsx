import { FormEvent, ReactNode, useEffect, useRef, useState } from "react";
import { Lock } from "lucide-react";
import { AppLockStatus, getAppLockStatus, signalChromeReady, unlockApp } from "../lib/ipcApi";
import { isMainWindow } from "../lib/windowLabel";
import { useTheme } from "../hooks/useTheme";
import styles from "./LockGate.module.css";
import { t } from "../i18n";

export function LockGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AppLockStatus | null>(() =>
    isMainWindow() ? null : { enabled: false, unlocked: true },
  );

  useEffect(() => {
    if (!isMainWindow()) return;
    let cancelled = false;
    const ask = (attemptsLeft: number) => {
      getAppLockStatus()
        .then((answer) => {
          if (!cancelled) setStatus(answer);
        })
        .catch(() => {
          if (cancelled) return;
          if (attemptsLeft > 0) window.setTimeout(() => ask(attemptsLeft - 1), 400);
          else setStatus({ enabled: true, unlocked: false });
        });
    };
    ask(4);
    return () => {
      cancelled = true;
    };
  }, []);

  if (status === null) return null;
  if (status.enabled && !status.unlocked) {
    return <LockScreen lockFile={status.file} onUnlocked={() => setStatus({ enabled: true, unlocked: true })} />;
  }
  return <>{children}</>;
}

function LockScreen({ onUnlocked, lockFile }: { onUnlocked: () => void; lockFile?: string }) {
  const [forgot, setForgot] = useState(false);
  const [copied, setCopied] = useState(false);
  useTheme();
  const [password, setPassword] = useState("");
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let said = false;
    const say = () => {
      if (said) return;
      said = true;
      void signalChromeReady();
      inputRef.current?.focus();
    };
    const frame = requestAnimationFrame(() => requestAnimationFrame(say));
    const timer = window.setTimeout(say, 40);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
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
      setPassword("");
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
        <button type="button" className={styles.link} aria-expanded={forgot} onClick={() => setForgot((v) => !v)}>
          {t("Forgot your password?")}
        </button>
        {forgot && (
          <div className={styles.help}>
            <p className={styles.helpText}>
              {t("The password only guards the start: it does not encrypt your bookmarks, history or tabs. To remove it, close Drift, delete this file and start Drift again. Nothing else is lost.")}
            </p>
            {lockFile && (
              <>
                <code className={styles.path}>{lockFile}</code>
                <button
                  type="button"
                  className={styles.copy}
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(lockFile)
                      .then(() => {
                        setCopied(true);
                        window.setTimeout(() => setCopied(false), 1800);
                      })
                      .catch(() => {});
                  }}
                >
                  {copied ? t("Copied") : t("Copy path")}
                </button>
              </>
            )}
          </div>
        )}
      </form>
    </div>
  );
}
