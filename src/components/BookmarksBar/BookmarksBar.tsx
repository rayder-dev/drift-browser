import { MouseEvent as ReactMouseEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { emitTo } from "@ipc/event";
import { listen } from "../../lib/events";
import { Check, ChevronDown, ChevronsRight, EyeOff, Folder as FolderIcon, X } from "lucide-react";
import { useBookmarks } from "../../lib/bookmarks";
import { groupBookmarksBySite } from "../../lib/bookmarkGroups";
import { useOverlayOpen } from "../../lib/overlayState";
import { OVERLAY_GAP_PX } from "../../lib/overlayGap";
import {
  Bookmark,
  BookmarkFolder,
  getBookmarkFolders,
  getHiddenLockStatus,
  HiddenLockStatus,
  hideOverlay,
  isBookmarklet,
  removeBookmark,
  setBookmarksHidden,
  showOverlay,
} from "../../lib/ipcApi";
import { Favicon } from "../TabCard/Favicon";
import styles from "./BookmarksBar.module.css";

import { t, tn } from "../../i18n";
import { windowLabel } from "../../lib/windowLabel";
import { TAB_BOOKMARKED_EVENT, type TabBookmarkedDetail } from "../../lib/bookmarkDrop";

const SAVED_NOTE_MS = 2600;

interface BookmarksBarProps {
  onNavigate: (url: string) => void;
  onRunBookmarklet: (bookmarkId: string) => void;
}

const JUST_ADDED_MS = 600;

const FOLDER_KIND = "bookmark-folder";
const FOLDER_WIDTH = 280;
const FOLDER_ROW_PX = 29;
const FOLDER_CHROME_PX = 46;
const FOLDER_MAX_ROWS = 10;
const FOLDER_MAX_HEIGHT = FOLDER_CHROME_PX + FOLDER_MAX_ROWS * FOLDER_ROW_PX;

const MENU_KIND = "bookmarks-bar-menu";
const MENU_WIDTH = 250;
const MENU_HEIGHT = 130;
const MENU_ROW_PX = 36;

const HIDDEN_CHIP = { visibility: "hidden", pointerEvents: "none" } as const;
const OVERFLOW_BUTTON_PX = 32;

export function BookmarksBar({ onNavigate, onRunBookmarklet }: BookmarksBarProps) {
  const allBookmarks = useBookmarks();
  const bookmarks = allBookmarks.filter((b) => !b.hidden);

  const [folders, setFolders] = useState<BookmarkFolder[]>([]);
  useEffect(() => {
    let heardChange = false;
    void getBookmarkFolders().then((first) => {
      if (!heardChange) setFolders(first);
    }).catch(() => undefined);
    const unlisten = listen<BookmarkFolder[]>("bookmark-folders-changed", (e) => {
      heardChange = true;
      setFolders(e.payload);
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  const folderChips = folders
    .filter((folder) => !folder.hidden)
    .map((folder) => ({ folder, bookmarks: bookmarks.filter((b) => b.folderId === folder.id) }));

  const filed = new Set(folders.map((f) => f.id));
  const groups = groupBookmarksBySite(
    bookmarks.filter((b) => !b.folderId || !filed.has(b.folderId)),
  );

  function hide(entries: Bookmark[]) {
    void setBookmarksHidden(
      entries.map((b) => b.url),
      true,
    );
  }
  const [hiddenLocked, setHiddenLocked] = useState(false);
  useEffect(() => {
    void getHiddenLockStatus()
      .then((status) => setHiddenLocked(status.enabled))
      .catch(() => {});
    const unlisten = listen<HiddenLockStatus>("hidden-lock-changed", (e) => setHiddenLocked(e.payload.enabled));
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);
  const hasHidden = hiddenLocked || allBookmarks.some((b) => b.hidden) || folders.some((f) => f.hidden);

  const [saved, setSaved] = useState<TabBookmarkedDetail | null>(null);
  useEffect(() => {
    let timer = 0;
    const onSaved = (e: Event) => {
      setSaved((e as CustomEvent<TabBookmarkedDetail>).detail);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setSaved(null), SAVED_NOTE_MS);
    };
    window.addEventListener(TAB_BOOKMARKED_EVENT, onSaved);
    return () => {
      window.removeEventListener(TAB_BOOKMARKED_EVENT, onSaved);
      window.clearTimeout(timer);
    };
  }, []);
  const savedIn = saved?.folderId ? folders.find((f) => f.id === saved.folderId)?.name : undefined;

  const folderOpen = useOverlayOpen(FOLDER_KIND);
  const menuOpen = useOverlayOpen(MENU_KIND);
  const barRef = useRef<HTMLDivElement>(null);

  function openMenu(e: ReactMouseEvent<HTMLDivElement>) {
    e.preventDefault();
    const chip = (e.target as HTMLElement).closest<HTMLElement>("[data-folder-id]");
    const folder = chip ? folders.find((f) => f.id === chip.dataset.folderId) : undefined;
    void showOverlay(
      MENU_KIND,
      {
        left: Math.max(8, Math.min(e.clientX, window.innerWidth - MENU_WIDTH - 8)),
        top: e.clientY + 4,
        width: MENU_WIDTH,
        height: hasHidden ? MENU_HEIGHT + MENU_ROW_PX : MENU_HEIGHT,
      },
      { ...(folder ? { folderId: folder.id, folderName: folder.name } : {}), hasHidden },
    );
  }

  useEffect(() => {
    if (!menuOpen) return;
    const close = () => void hideOverlay();
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menuOpen]);

  const chipBookmarks: Bookmark[][] = [
    ...folderChips.map((chip) => chip.bookmarks),
    ...groups.map((group) => group.bookmarks),
  ];

  const [overflowFrom, setOverflowFrom] = useState<number | null>(null);
  const chipsKey = chipBookmarks.map((list) => list.map((b) => `${b.id}:${b.title}`).join(",")).join("|");
  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const measure = () => {
      const chips = Array.from(bar.querySelectorAll<HTMLElement>("[data-chip-index]"));
      const edge = bar.clientWidth - parseFloat(getComputedStyle(bar).paddingRight || "0");
      const firstPast = (limit: number) =>
        chips.findIndex((chip) => chip.offsetLeft + chip.offsetWidth > limit);
      let from = firstPast(edge);
      if (from !== -1) from = firstPast(edge - OVERFLOW_BUTTON_PX);
      setOverflowFrom(from === -1 ? null : from);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [chipsKey]);
  const overflowBookmarks = overflowFrom === null ? [] : chipBookmarks.slice(overflowFrom).flat();
  const chipProps = (index: number) => {
    const hidden = overflowFrom !== null && index >= overflowFrom;
    return {
      "data-chip-index": index,
      "aria-hidden": hidden || undefined,
      style: hidden ? HIDDEN_CHIP : undefined,
    };
  };

  const knownIdsRef = useRef<Set<string> | null>(null);
  const [justAddedId, setJustAddedId] = useState<string | null>(null);
  const bookmarkIdsKey = bookmarks.map((b) => b.id).join("\n");

  useEffect(() => {
    const ids = new Set(bookmarks.map((b) => b.id));
    const known = knownIdsRef.current;
    if (known) {
      const added = bookmarks.find((b) => !known.has(b.id));
      if (added) {
        setJustAddedId(added.id);
        const timer = setTimeout(() => setJustAddedId(null), JUST_ADDED_MS);
        knownIdsRef.current = ids;
        return () => clearTimeout(timer);
      }
    }
    knownIdsRef.current = ids;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookmarkIdsKey]);

  useEffect(() => {
    const unlisten = listen<{ url: string; id?: string }>("bookmark-folder-picked", (event) => {
      const { url, id } = event.payload;
      if (isBookmarklet(url)) {
        if (id) onRunBookmarklet(id);
        return;
      }
      onNavigate(url);
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [onNavigate, onRunBookmarklet]);

  useEffect(() => {
    if (!folderOpen) return;
    function handleClick(e: MouseEvent) {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        void hideOverlay();
      }
    }
    document.addEventListener("click", handleClick);
    return () => document.removeEventListener("click", handleClick);
  }, [folderOpen]);

  function openFolder(
    group: { site: string; bookmarks: Bookmark[]; folderId?: string; ids?: string[] },
    trigger: HTMLElement,
  ) {
    if (folderOpen) {
      void hideOverlay();
      return;
    }
    const rect = trigger.getBoundingClientRect();
    const height = Math.min(
      FOLDER_CHROME_PX + Math.max(group.bookmarks.length, 1) * FOLDER_ROW_PX,
      FOLDER_MAX_HEIGHT,
    );
    void showOverlay(
      FOLDER_KIND,
      {
        left: Math.max(8, Math.min(rect.left, window.innerWidth - FOLDER_WIDTH - 8)),
        top: (barRef.current?.getBoundingClientRect().bottom ?? rect.bottom) + OVERLAY_GAP_PX,
        width: FOLDER_WIDTH,
        height,
      },
      { site: group.site, bookmarks: group.bookmarks, folderId: group.folderId, ids: group.ids },
    );
  }

  return (
    <div className={styles.bar} ref={barRef} onContextMenu={openMenu} data-drop-target="bookmarks">
      {saved && (
        <span className={styles.saved} role="status">
          <Check size={12} strokeWidth={2.5} />
          <span className={styles.savedText}>{savedIn ? t("Saved to “{0}”: {1}", { 0: savedIn, 1: saved.title }) : t("Saved: {0}", { 0: saved.title })}</span>
        </span>
      )}
      {folderChips.map(({ folder, bookmarks: filed }, index) => (
        <span key={folder.id} className={styles.chip} data-folder-id={folder.id} {...chipProps(index)}>
          <button
            type="button"
            className={styles.chipOpen}
            aria-haspopup="menu"
            title={tn(filed.length, "{n} bookmark in {name}", "{n} bookmarks in {name}", { name: folder.name })}
            onClick={(e) =>
              openFolder({ site: folder.name, bookmarks: filed, folderId: folder.id }, e.currentTarget)
            }
          >
            <FolderIcon size={13} strokeWidth={2.25} className={styles.chipFolderIcon} />
            <span className={styles.chipLabel}>{folder.name}</span>
            <span className={styles.chipCount}>{filed.length}</span>
            <ChevronDown size={11} strokeWidth={2.5} className={styles.chipChevron} />
          </button>
          {filed.length > 0 && (
            <button
              type="button"
              className={styles.hide}
              title={t("Hide {0} from this bar", { 0: folder.name })}
              aria-label={t("Hide the folder {0} from the bar", { 0: folder.name })}
              onClick={() => hide(filed)}
            >
              <EyeOff size={11} strokeWidth={2.5} />
            </button>
          )}
        </span>
      ))}

      {bookmarks.length === 0 && folderChips.length === 0 ? (
        <span className={styles.hint}>
          {t("No bookmarks yet – click the star in the address bar to add one.")}
        </span>
      ) : (
        groups.map((group, groupIndex) => {
          const index = folderChips.length + groupIndex;
          const single = group.bookmarks.length === 1 ? group.bookmarks[0] : null;

          if (single) {
            return (
              <span
                key={single.id}
                className={single.id === justAddedId ? `${styles.chip} ${styles.chipAdded}` : styles.chip}
                {...chipProps(index)}
              >
                <button
                  type="button"
                  className={styles.chipOpen}
                  onClick={(e) => {
                    if (isBookmarklet(single.url)) onRunBookmarklet(single.id);
                    else if (e.ctrlKey || e.metaKey) void emitTo(windowLabel(), "open-new-tab", { url: single.url });
                    else onNavigate(single.url);
                  }}
                  onAuxClick={(e) => {
                    if (e.button !== 1 || isBookmarklet(single.url)) return;
                    e.preventDefault();
                    void emitTo(windowLabel(), "open-new-tab", { url: single.url });
                  }}
                  title={single.url}
                >
                  <Favicon url={single.url} size={13} />
                  <span className={styles.chipLabel}>{single.title}</span>
                </button>
                <button
                  type="button"
                  className={styles.hide}
                  title={t("Hide from this bar")}
                  aria-label={t("Hide bookmark {0} from the bar", { 0: single.title })}
                  onClick={() => hide([single])}
                >
                  <EyeOff size={11} strokeWidth={2.5} />
                </button>
                <button
                  type="button"
                  className={styles.remove}
                  title={t("Remove bookmark")}
                  aria-label={t("Remove bookmark {0}", { 0: single.title })}
                  onClick={() => void removeBookmark(single.url)}
                >
                  <X size={11} strokeWidth={2.5} />
                </button>
              </span>
            );
          }

          const justAdded = group.bookmarks.some((b) => b.id === justAddedId);
          return (
            <span
              key={group.site}
              className={justAdded ? `${styles.chip} ${styles.chipAdded}` : styles.chip}
              {...chipProps(index)}
            >
              <button
                type="button"
                className={styles.chipOpen}
                aria-haspopup="menu"
                title={tn(group.bookmarks.length, "{n} bookmark on {site}", "{n} bookmarks on {site}", { site: group.site })}
                onClick={(e) => openFolder(group, e.currentTarget)}
              >
                <Favicon url={group.bookmarks[0].url} size={13} />
                <span className={styles.chipLabel}>{group.site}</span>
                <span className={styles.chipCount}>{group.bookmarks.length}</span>
                <ChevronDown size={11} strokeWidth={2.5} className={styles.chipChevron} />
              </button>
              <button
                type="button"
                className={styles.hide}
                title={t("Hide {0} from this bar", { 0: group.site })}
                aria-label={t("Hide {0} bookmarks on {1} from the bar", { 0: group.bookmarks.length, 1: group.site })}
                onClick={() => hide(group.bookmarks)}
              >
                <EyeOff size={11} strokeWidth={2.5} />
              </button>
            </span>
          );
        })
      )}

      {overflowBookmarks.length > 0 && (
        <button
          type="button"
          className={styles.overflow}
          aria-haspopup="menu"
          title={tn(overflowBookmarks.length, "{n} more bookmark", "{n} more bookmarks")}
          aria-label={tn(overflowBookmarks.length, "{n} more bookmark", "{n} more bookmarks")}
          onClick={(e) =>
            openFolder(
              {
                site: t("Other bookmarks"),
                bookmarks: overflowBookmarks,
                ids: overflowBookmarks.map((b) => b.id),
              },
              e.currentTarget,
            )
          }
        >
          <ChevronsRight size={14} strokeWidth={2.25} />
        </button>
      )}
    </div>
  );
}
