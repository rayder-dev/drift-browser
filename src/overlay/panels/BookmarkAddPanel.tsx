import { useEffect, useRef, useState } from "react";
import {
  addBookmark,
  BookmarkFolder,
  createBookmarkFolder,
  getBookmarkFolders,
  hideOverlay,
  setBookmarkFolder,
} from "../../lib/tauriApi";
import { t } from "../../i18n";

export interface BookmarkAddPayload {
  url: string;
  /** What the bookmark would be called if nobody typed anything. */
  title: string;
}

// The name is asked for before anything is saved, so a bookmark never has to
// be made, found in the manager and renamed just to read the way it should.
// Lives in the overlay webview for the same reason the other dropdowns do: a
// popup drawn in the chrome document is painted over by the page below it.
// The choice that means "make a folder with the name typed below".
const NEW_FOLDER = "__new__";

export function BookmarkAddPanel({ payload }: { payload: BookmarkAddPayload }) {
  const [name, setName] = useState(payload.title);
  const inputRef = useRef<HTMLInputElement>(null);
  // Where it is filed: nowhere (it then groups under its site, as before), in
  // one of the folders, or in a new one. Filing it here is what keeps ten clips
  // and ten let's-plays of one site from landing in the same chip.
  const [folders, setFolders] = useState<BookmarkFolder[]>([]);
  const [folderId, setFolderId] = useState("");
  const [newFolderName, setNewFolderName] = useState("");

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  useEffect(() => {
    // Ordinary folders only: a private one is not offered from a panel that
    // opens over every page.
    void getBookmarkFolders()
      .then((list) => setFolders(list.filter((folder) => !folder.hidden)))
      .catch(() => {});
  }, []);

  async function save() {
    // Left empty, the address stands in: a bookmark with no label at all is
    // a blank chip on the bar.
    await addBookmark(payload.url, name.trim() || payload.title || payload.url);
    try {
      let target: string | null = folderId || null;
      if (folderId === NEW_FOLDER) {
        const typed = newFolderName.trim();
        target = typed ? (await createBookmarkFolder(typed)).id : null;
      }
      if (target) await setBookmarkFolder([payload.url], target);
    } catch {
      // The bookmark is saved either way; only the filing did not happen.
    }
    void hideOverlay();
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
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
