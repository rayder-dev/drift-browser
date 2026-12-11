import { useEffect, useState } from "react";
import { emitTo } from "@ipc/event";
import { listen } from "../../lib/events";
import { EyeOff, Folder as FolderIcon, Pencil, X } from "lucide-react";
import { Bookmark, hideOverlay, isBookmarklet, removeBookmark, renameBookmark, setBookmarksHidden } from "../../lib/ipcApi";
import { siteOf } from "../../lib/bookmarkGroups";
import { Favicon } from "../../components/TabCard/Favicon";
import styles from "../../components/BookmarksBar/BookmarkFolder.module.css";
import { t } from "../../i18n";
import { windowLabel } from "../../lib/windowLabel";

export interface BookmarkFolderPayload {
  site: string;
  bookmarks: Bookmark[];
  folderId?: string;
  ids?: string[];
}

export function BookmarkFolderPanel({ payload }: { payload: BookmarkFolderPayload }) {
  const [bookmarks, setBookmarks] = useState(payload.bookmarks);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  function startRename(bookmark: Bookmark) {
    setDraft(bookmark.title || bookmark.url);
    setEditingId(bookmark.id);
  }

  function commitRename(bookmark: Bookmark) {
    const next = draft.trim();
    setEditingId(null);
    if (next && next !== bookmark.title) void renameBookmark(bookmark.url, next);
  }

  useEffect(() => {
    const unlisten = listen<Bookmark[]>("bookmarks-changed", (event) => {
      const remaining = event.payload.filter((b) => {
        if (b.hidden) return false;
        if (payload.ids) return payload.ids.includes(b.id);
        return payload.folderId
          ? b.folderId === payload.folderId
          : siteOf(b.url) === payload.site && !b.folderId;
      });
      if (remaining.length === 0 && !payload.folderId) {
        void hideOverlay();
        return;
      }
      setBookmarks(remaining);
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [payload.site, payload.folderId, payload.ids]);

  function open(bookmark: Bookmark, newTab: boolean) {
    void hideOverlay();
    if (newTab && !isBookmarklet(bookmark.url)) {
      void emitTo(windowLabel(), "open-new-tab", { url: bookmark.url });
      return;
    }
    void emitTo(windowLabel(), "bookmark-folder-picked", { url: bookmark.url, id: bookmark.id });
  }

  return (
    <div className={styles.panel} role="menu">
      <div className={styles.header}>
        {payload.folderId || !bookmarks[0] ? (
          <FolderIcon size={14} strokeWidth={2.25} />
        ) : (
          <Favicon url={bookmarks[0].url} size={14} />
        )}
        <span className={styles.headerSite}>{payload.site}</span>
        <span className={styles.headerCount}>{bookmarks.length}</span>
      </div>
      <div className={styles.list}>
        {bookmarks.length === 0 && <div className={styles.empty}>{t("This folder is empty")}</div>}
        {bookmarks.map((bookmark) => (
          <span key={bookmark.id} className={styles.item}>
            {editingId === bookmark.id ? (
              <input
                className={styles.itemInput}
                value={draft}
                autoFocus
                spellCheck={false}
                aria-label={t("Rename bookmark")}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitRename(bookmark);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    setEditingId(null);
                  }
                }}
                onBlur={() => setEditingId(null)}
              />
            ) : (
              <button
                type="button"
                className={styles.itemOpen}
                role="menuitem"
                title={bookmark.url}
                onClick={(e) => open(bookmark, e.ctrlKey || e.metaKey)}
                onAuxClick={(e) => {
                  if (e.button !== 1) return;
                  e.preventDefault();
                  open(bookmark, true);
                }}
              >
                <Favicon url={bookmark.url} size={13} />
                <span className={styles.itemLabel}>{bookmark.title || bookmark.url}</span>
              </button>
            )}
            <button
              type="button"
              className={styles.itemHide}
              title={t("Rename bookmark")}
              aria-label={t("Rename {0}", { 0: bookmark.title || bookmark.url })}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => startRename(bookmark)}
            >
              <Pencil size={11} strokeWidth={2.5} />
            </button>
            <button
              type="button"
              className={styles.itemHide}
              title={t("Hide from the bar")}
              aria-label={t("Hide bookmark {0} from the bar", { 0: bookmark.title || bookmark.url })}
              onClick={() => void setBookmarksHidden([bookmark.url], true)}
            >
              <EyeOff size={11} strokeWidth={2.5} />
            </button>
            <button
              type="button"
              className={styles.itemRemove}
              title={t("Remove bookmark")}
              aria-label={t("Remove bookmark {0}", { 0: bookmark.title || bookmark.url })}
              onClick={() => void removeBookmark(bookmark.url)}
            >
              <X size={11} strokeWidth={2.5} />
            </button>
          </span>
        ))}
      </div>
    </div>
  );
}
