import { useEffect, useRef, useState } from "react";
import { emitTo } from "@tauri-apps/api/event";
import { EyeOff, FolderPlus, Pencil, Trash2 } from "lucide-react";
import {
  createBookmarkFolder,
  deleteBookmarkFolder,
  HIDDEN_URL,
  hideOverlay,
  renameBookmarkFolder,
} from "../../lib/tauriApi";
import styles from "../../components/Toolbar/OverflowMenu.module.css";
import { t } from "../../i18n";
import { windowLabel } from "../../lib/windowLabel";

/** What the bookmarks bar knew when it was right-clicked: the folder under the
 * pointer, if it was on a folder's chip. */
export interface BookmarksBarMenuPayload {
  folderId?: string;
  folderName?: string;
  /** There are hidden bookmarks (or a password on them) to go to. */
  hasHidden?: boolean;
}

type Mode = "menu" | "new" | "rename" | "delete";

/**
 * The bookmarks bar's right-click menu: make a folder, and for a folder's own
 * chip also rename or delete it. Making and renaming ask for the name in the
 * menu itself (a dialog would not fit over the bar); deleting asks first,
 * though only the folder goes, never the bookmarks in it.
 */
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
    if (payload.folderId) await deleteBookmarkFolder(payload.folderId);
    void hideOverlay();
  }

  // The panel itself, for the name box and the delete question: the menu list
  // draws its own background, and without one here these floated unframed over
  // the page.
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
      {/* The hidden bookmarks page asks for the password itself when there is
          one, so this only has to open it. */}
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
