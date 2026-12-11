import { useEffect, useRef, useState } from "react";
import {
  addBookmark,
  BookmarkFolder,
  createBookmarkFolder,
  getBookmarkFolders,
  hideOverlay,
  setBookmarkFolder,
} from "../../lib/ipcApi";
import { t } from "../../i18n";

export interface BookmarkAddPayload {
  url: string;
  title: string;
}

const NEW_FOLDER = "__new__";

export function BookmarkAddPanel({ payload }: { payload: BookmarkAddPayload }) {
  const [name, setName] = useState(payload.title);
  const inputRef = useRef<HTMLInputElement>(null);
  const [folders, setFolders] = useState<BookmarkFolder[]>([]);
  const [folderId, setFolderId] = useState("");
  const [newFolderName, setNewFolderName] = useState("");

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  useEffect(() => {
    void getBookmarkFolders()
      .then((list) => setFolders(list.filter((folder) => !folder.hidden)))
      .catch(() => {});
  }, []);

  const savingRef = useRef(false);

  async function save() {
    if (savingRef.current) return;
    savingRef.current = true;
    try {
      await addBookmark(payload.url, name.trim() || payload.title || payload.url);
    } catch {
      savingRef.current = false;
      return;
    }
    try {
      let target: string | null = folderId || null;
      if (folderId === NEW_FOLDER) {
        const typed = newFolderName.trim();
        target = typed ? (await createBookmarkFolder(typed)).id : null;
      }
      if (target) await setBookmarkFolder([payload.url], target);
    } catch {
      void 0;
    }
    void hideOverlay();
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.nativeEvent.isComposing || e.repeat) return;
      void save();
    } else if (e.key === "Escape") {
      e.preventDefault();
      void hideOverlay();
    }
  }

  const button: React.CSSProperties = {
    height: 28,
    padding: "0 14px",
    borderRadius: 6,
    border: "1px solid var(--border-soft)",
    background: "transparent",
    color: "var(--text-primary)",
    fontSize: 12,
    cursor: "pointer",
  };

  return (
    <div
      role="dialog"
      aria-label={t("Add bookmark")}
      style={{
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        gap: 8,
        padding: 12,
        background: "var(--bg-panel)",
        border: "1px solid var(--border-soft)",
        borderRadius: 10,
      }}
    >
      <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-primary)" }}>{t("Add bookmark")}</div>
      <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11, color: "var(--text-tertiary)" }}>
        {t("Name")}
        <input
          ref={inputRef}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={handleKeyDown}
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
      </label>
      <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11, color: "var(--text-tertiary)" }}>
        {t("Folder")}
        <select
          value={folderId}
          onChange={(e) => setFolderId(e.target.value)}
          style={{
            height: 28,
            padding: "0 6px",
            borderRadius: 6,
            border: "1px solid var(--border-soft)",
            background: "var(--bg-input, transparent)",
            color: "var(--text-primary)",
            fontSize: 12.5,
          }}
        >
          <option value="">{t("No folder")}</option>
          {folders.map((folder) => (
            <option key={folder.id} value={folder.id}>
              {folder.name}
            </option>
          ))}
          <option value={NEW_FOLDER}>{t("New folder…")}</option>
        </select>
      </label>
      {folderId === NEW_FOLDER && (
        <input
          value={newFolderName}
          onChange={(e) => setNewFolderName(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={t("Folder name")}
          aria-label={t("Folder name")}
          spellCheck={false}
          autoFocus
          onFocus={(e) => { e.currentTarget.style.borderColor = "var(--accent)"; }}
          onBlur={(e) => { e.currentTarget.style.borderColor = "var(--border-soft)"; }}
          style={{
            height: 34,
            padding: "0 12px",
            borderRadius: 10,
            border: "1px solid var(--border-soft)",
            background: "var(--bg-panel)",
            color: "var(--text-primary)",
            fontSize: 13,
            fontFamily: "var(--font-ui)",
            outline: "none",
          }}
        />
      )}
      <div
        title={payload.url}
        style={{
          fontSize: 11,
          color: "var(--text-tertiary)",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {payload.url}
      </div>
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: "auto" }}>
        <button type="button" style={button} onClick={() => void hideOverlay()}>
          {t("Cancel")}
        </button>
        <button
          type="button"
          style={{ ...button, background: "var(--accent)", borderColor: "var(--accent)", color: "var(--on-accent, #fff)" }}
          onClick={() => void save()}
        >
          {t("Save")}
        </button>
      </div>
    </div>
  );
}
