import { useEffect, useRef, useState } from "react";
import { emitTo } from "@ipc/event";
import { EyeOff, FolderPlus, Pencil, Trash2 } from "lucide-react";
import {
  createBookmarkFolder,
  deleteBookmarkFolder,
  HIDDEN_URL,
  hideOverlay,
  renameBookmarkFolder,
} from "../../lib/ipcApi";
import styles from "../../components/Toolbar/OverflowMenu.module.css";
import { t } from "../../i18n";
import { windowLabel } from "../../lib/windowLabel";

export interface BookmarksBarMenuPayload {
  folderId?: string;
  folderName?: string;
  hasHidden?: boolean;
}

type Mode = "menu" | "new" | "rename" | "delete";

export function BookmarksBarMenuPanel({ payload }: { payload: BookmarksBarMenuPayload }) {
  const [mode, setMode] = useState<Mode>("menu");
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (mode === "new" || mode === "rename") {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [mode]);

  function start(next: Mode) {
    setError(null);
    setDraft(next === "rename" ? (payload.folderName ?? "") : "");
    setMode(next);
  }

  async function submit() {
    const name = draft.trim();
    if (!name) return;
    try {
      if (mode === "new") await createBookmarkFolder(name);
      else if (mode === "rename" && payload.folderId) await renameBookmarkFolder(payload.folderId, name);
      void hideOverlay();
    } catch (err) {
      setError(typeof err === "string" ? err : t("Couldn’t save that folder."));
    }
  }

  async function remove() {
    try {
      if (payload.folderId) await deleteBookmarkFolder(payload.folderId);
      void hideOverlay();
    } catch (err) {
      setError(typeof err === "string" ? err : t("Couldn’t delete that folder."));
    }
  }

  const box: React.CSSProperties = {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    padding: 10,
    width: "100%",
    height: "100%",
    boxSizing: "border-box",
    background: "var(--bg-panel)",
    border: "1px solid var(--border-soft)",
    borderRadius: 10,
  };
  const button: React.CSSProperties = {
    height: 28,
    padding: "0 12px",
    borderRadius: 6,
    border: "1px solid var(--border-soft)",
    background: "transparent",
    color: "var(--text-primary)",
    fontSize: 12,
    cursor: "pointer",
  };
  const primary: React.CSSProperties = {
    ...button,
    background: "var(--accent)",
    borderColor: "var(--accent)",
    color: "var(--on-accent, #fff)",
  };

  if (mode === "new" || mode === "rename") {
    return (
      <form
        style={box}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label style={{ fontSize: 11, color: "var(--text-tertiary)" }}>
          {mode === "new" ? t("New folder") : t("Rename folder")}
        </label>
        <input
          ref={inputRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              void hideOverlay();
            }
          }}
          placeholder={t("Folder name")}
          aria-label={t("Folder name")}
          spellCheck={false}
          style={{
            height: 28,
            padding: "0 8px",
            borderRadius: 6,
            border: "1px solid var(--border-soft)",
            background: "var(--bg-input, transparent)",
            color: "var(--text-primary)",
            fontSize: 13,
            outline: "none",
          }}
        />
        {error && <div style={{ fontSize: 11, color: "var(--status-red, #e5484d)" }}>{error}</div>}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" style={button} onClick={() => void hideOverlay()}>
            {t("Cancel")}
          </button>
          <button type="submit" style={primary}>
            {mode === "new" ? t("Create") : t("Save")}
          </button>
        </div>
      </form>
    );
  }

  if (mode === "delete") {
    return (
      <div style={box}>
        <div style={{ fontSize: 12, color: "var(--text-primary)", lineHeight: 1.4 }}>
          {t("Delete the folder “{0}”? Its bookmarks stay and go back to their sites.", {
            0: payload.folderName ?? "",
          })}
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" style={button} onClick={() => void hideOverlay()}>
            {t("Cancel")}
          </button>
          <button
            type="button"
            style={{ ...primary, background: "var(--status-red, #e5484d)", borderColor: "var(--status-red, #e5484d)" }}
            onClick={() => void remove()}
          >
            {t("Delete")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.menu} role="menu" style={{ position: "static", inset: "auto", width: "100%", height: "auto" }}>
      <button className={styles.item} role="menuitem" onClick={() => start("new")}>
        <FolderPlus size={14} strokeWidth={2.25} />
        {t("New folder…")}
      </button>
      {payload.hasHidden && (
        <button
          className={styles.item}
          role="menuitem"
          onClick={() => {
            void emitTo(windowLabel(), "open-new-tab", { url: HIDDEN_URL });
            void hideOverlay();
          }}
        >
          <EyeOff size={14} strokeWidth={2.25} />
          {t("Hidden bookmarks")}
        </button>
      )}
      {payload.folderId && (
        <>
          <button className={styles.item} role="menuitem" onClick={() => start("rename")}>
            <Pencil size={14} strokeWidth={2.25} />
            {t("Rename folder…")}
          </button>
          <button className={styles.item} role="menuitem" onClick={() => start("delete")}>
            <Trash2 size={14} strokeWidth={2.25} />
            {t("Delete folder")}
          </button>
        </>
      )}
    </div>
  );
}
