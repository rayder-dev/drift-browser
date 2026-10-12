import { useEffect, useState } from "react";
import { emitTo } from "@tauri-apps/api/event";
import { listen } from "../../lib/events";
import { EyeOff, Folder as FolderIcon, Pencil, X } from "lucide-react";
import { Bookmark, hideOverlay, removeBookmark, renameBookmark, setBookmarksHidden } from "../../lib/tauriApi";
import { siteOf } from "../../lib/bookmarkGroups";
import { Favicon } from "../../components/TabCard/Favicon";
import styles from "../../components/BookmarksBar/BookmarkFolder.module.css";
import { t } from "../../i18n";
import { windowLabel } from "../../lib/windowLabel";

export interface BookmarkFolderPayload {
  /** What the chip said: a site, or a user-made folder's name. */
  site: string;
  bookmarks: Bookmark[];
  /** Set when the chip stands for a folder rather than a site — the two are
   * kept current by different rules, so the panel has to know which it is. */
  folderId?: string;
  /** Set for the bar's "»" list: a fixed set of bookmarks — whatever did not
   * fit on the bar when it was opened — rather than one site or folder. */
  ids?: string[];
}

// The list behind a site's folder chip on the bookmarks bar. Lives in the
// overlay webview for the same reason every other chrome dropdown does: a
// popup drawn in the chrome document is painted over by the native content
// webview the moment it extends past the bar.
//
// Opening navigates through the bar rather than here — the chrome owns the
// active tab, this document doesn't know which one that is — so a pick is
// relayed as an event, the same shape SuggestionsPanel uses. Removing, by
// contrast, is self-sufficient: `remove_bookmark` takes a URL and broadcasts
// its own change event, which every list in the app is already listening to.
export function BookmarkFolderPanel({ payload }: { payload: BookmarkFolderPayload }) {
  // Seeded from the payload the bar sent, then kept current from the
  // backend's own broadcast: removing an entry here would otherwise leave it
  // on screen until the dropdown was closed and reopened. Closes itself once
  // the last bookmark for the site is gone, since the chip that opened it is
  // gone too.
  const [bookmarks, setBookmarks] = useState(payload.bookmarks);
  // The row being renamed in place, and what has been typed so far. A whole
  // dialog would not fit in this narrow list; the name is edited where it is.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  function startRename(bookmark: Bookmark) {
    setDraft(bookmark.title || bookmark.url);
    setEditingId(bookmark.id);
  }

  function commitRename(bookmark: Bookmark) {
    const next = draft.trim();
    setEditingId(null);
    // Emptied or unchanged saves nothing: an empty name would leave a blank
    // chip on the bar.
    if (next && next !== bookmark.title) void renameBookmark(bookmark.url, next);
  }

  useEffect(() => {
    const unlisten = listen<Bookmark[]>("bookmarks-changed", (event) => {
      // Hidden ones drop out of this list for the same reason they drop off
      // the bar: this dropdown *is* the bar's chip, opened. Which bookmarks
      // belong here depends on what the chip was — everything filed into a
      // folder, or everything from one site that nobody filed.
      const remaining = event.payload.filter((b) => {
        if (b.hidden) return false;
        if (payload.ids) return payload.ids.includes(b.id);
        return payload.folderId
          ? b.folderId === payload.folderId
          : siteOf(b.url) === payload.site && !b.folderId;
      });
      // A site's chip is gone once its last bookmark is, so the dropdown goes
      // with it. A folder's chip stays (an empty folder is still there to be
      // filled), so its dropdown stays too and says so.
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
    // Middle click and Ctrl+click open a new tab, as in every browser. A
    // bookmarklet always goes to the bar, which runs it in the page.
    if (newTab && !bookmark.url.startsWith("javascript:")) {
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
            {/* Hiding one entry out of a site's folder — the finer-grained
                counterpart to hiding the whole chip from the bar. */}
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
