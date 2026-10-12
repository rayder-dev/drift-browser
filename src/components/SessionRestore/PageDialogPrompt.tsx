import { useEffect, useState } from "react";
import { KeyRound, LogOut, MessageSquare } from "lucide-react";
import { ModalShell } from "../Modal/ModalShell";
import { MODAL_LAYER } from "../Modal/modalLayers";
import styles from "./CloseWindowPrompt.module.css";
import { t } from "../../i18n";

/** A dialog a page asked for — see src-tauri/src/page_dialogs.rs. */
export interface PageDialog {
  id: number;
  tabId: string;
  kind: "alert" | "confirm" | "prompt" | "beforeunload" | "auth";
  message: string;
  defaultText: string;
  url: string;
}

export interface PageDialogAnswer {
  accept: boolean;
  text?: string;
  username?: string;
  password?: string;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

const inputStyle = {
  width: "100%",
  boxSizing: "border-box" as const,
  height: 34,
  padding: "0 10px",
  marginTop: 8,
  border: "1px solid var(--border)",
  borderRadius: "var(--radius-sm)",
  background: "var(--bg-app)",
  color: "var(--text-primary)",
  font: "inherit",
};

/**
 * `alert`, `confirm`, `prompt`, "Leave this site?" and an HTTP sign-in,
 * asked in the browser's own voice rather than in the engine's windows.
 * Which site is asking is always said — a page must not be able to pass
 * its words off as the browser's.
 */
export function PageDialogPrompt({ dialog, onAnswer }: { dialog: PageDialog | null; onAnswer: (answer: PageDialogAnswer) => void }) {
  const [text, setText] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");

  useEffect(() => {
    setText(dialog?.defaultText ?? "");
    setUsername("");
    setPassword("");
  }, [dialog]);

  if (!dialog) return null;

  const host = hostOf(dialog.url);
  const cancel = () => onAnswer({ accept: false });
  const accept = () =>
    onAnswer(
      dialog.kind === "prompt"
        ? { accept: true, text }
        : dialog.kind === "auth"
          ? { accept: true, username, password }
          : { accept: true },
    );

  let title: string;
  let body: string;
  let acceptLabel = t("OK");
  let cancelLabel: string | null = t("Cancel");
  let Icon = MessageSquare;
  switch (dialog.kind) {
    case "beforeunload":
      title = t("Leave this site?");
      body = t("Changes you made may not be saved.");
      acceptLabel = t("Leave");
      cancelLabel = t("Stay");
      Icon = LogOut;
      break;
    case "auth":
      title = t("Sign in");
      body = dialog.message
        ? t("{0} asks for a username and password: {1}", { 0: host, 1: dialog.message })
        : t("{0} asks for a username and password.", { 0: host });
      acceptLabel = t("Sign in");
      Icon = KeyRound;
      break;
    case "alert":
      title = t("{0} says", { 0: host });
      body = dialog.message;
      cancelLabel = null;
      break;
    default:
      title = t("{0} says", { 0: host });
      body = dialog.message;
  }

  return (
    <ModalShell open onClose={cancel} label={title} layer={MODAL_LAYER.confirm} className={styles.card}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          accept();
        }}
      >
        <div className={styles.title}>
          <Icon className={styles.icon} size={17} strokeWidth={2.4} aria-hidden />
          {title}
        </div>
        {body && <p className={styles.body} style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{body}</p>}
        {dialog.kind === "prompt" && (
          <input style={inputStyle} autoFocus value={text} aria-label={title} onChange={(e) => setText(e.target.value)} />
        )}
        {dialog.kind === "auth" && (
          <>
            <input
              style={inputStyle}
              autoFocus
              autoComplete="username"
              placeholder={t("Username")}
              aria-label={t("Username")}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
            <input
              style={inputStyle}
              type="password"
              autoComplete="current-password"
              placeholder={t("Password")}
              aria-label={t("Password")}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </>
        )}
        <div className={styles.actions}>
          {cancelLabel && (
            <button type="button" className={styles.keep} onClick={cancel}>
              {cancelLabel}
            </button>
          )}
          <button type="submit" className={dialog.kind === "beforeunload" ? styles.close : styles.keep} autoFocus={dialog.kind !== "prompt" && dialog.kind !== "auth"}>
            {acceptLabel}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}
