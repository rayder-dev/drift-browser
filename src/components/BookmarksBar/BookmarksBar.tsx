import { MouseEvent as ReactMouseEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { emitTo } from "@tauri-apps/api/event";
import { listen } from "../../lib/events";
import { ChevronDown, ChevronsRight, EyeOff, Folder as FolderIcon, X } from "lucide-react";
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
} from "../../lib/tauriApi";
import { Favicon } from "../TabCard/Favicon";
import styles from "./BookmarksBar.module.css";

import { t, tn } from "../../i18n";
import { windowLabel } from "../../lib/windowLabel";

interface BookmarksBarProps {
  onNavigate: (url: string) => void;
  /** Called instead of `onNavigate` for a `javascript:` bookmark, which is
   * executed in the current page rather than opened. */
  onRunBookmarklet: (bookmarkId: string) => void;
}

// How long the newly-added chip's highlight animation plays — must match
// `bookmarkAdded`'s CSS animation-duration below.
const JUST_ADDED_MS = 600;

const FOLDER_KIND = "bookmark-folder";
const FOLDER_WIDTH = 280;
const FOLDER_ROW_PX = 29;
const FOLDER_CHROME_PX = 46;
/** Up to this many bookmarks the list's window grows with them; past it the
 * window stops and the list scrolls inside it. */
const FOLDER_MAX_ROWS = 10;
const FOLDER_MAX_HEIGHT = FOLDER_CHROME_PX + FOLDER_MAX_ROWS * FOLDER_ROW_PX;

// The right-click menu: make a folder, and on a folder's chip rename or
// delete it. Opens over the bar, at the pointer.
const MENU_KIND = "bookmarks-bar-menu";
const MENU_WIDTH = 250;
const MENU_HEIGHT = 130;
/** What the "Hidden bookmarks" row adds to the menu's window. */
const MENU_ROW_PX = 36;

// A chip behind the "»" button: kept in the layout so the bar can still
// measure where it would be, but neither seen nor reachable here.
const HIDDEN_CHIP = { visibility: "hidden", pointerEvents: "none" } as const;
const OVERFLOW_BUTTON_PX = 32;

export function BookmarksBar({ onNavigate, onRunBookmarklet }: BookmarksBarProps) {
  // Hidden ones are still bookmarks everywhere else — the manager, search
  // suggestions, the address-bar star, an export. This bar is the one place
  // that filters them out, which is exactly what hiding means here; the way
  // back to them is "Hidden bookmarks" in the overflow menu.
  const allBookmarks = useBookmarks();
  const bookmarks = allBookmarks.filter((b) => !b.hidden);

  // Folders the user made (see bookmarks/folders.rs). They come first on the
  // bar and under their own names — the whole point of filing something is
  // that it stops being found under the site it happens to live on.
  const [folders, setFolders] = useState<BookmarkFolder[]>([]);
  useEffect(() => {
    void getBookmarkFolders().then(setFolders);
    const unlisten = listen<BookmarkFolder[]>("bookmark-folders-changed", (e) =>
      setFolders(e.payload),
    );
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  // Every ordinary folder gets a chip, empty or not, as in Chrome: a folder
  // someone has just made has to be somewhere they can see it, and a chip that
  // opens onto "this folder is empty" is how they learn what to do next.
  // (Until this bar hid empty folders, so a new one looked as if it had not
  // been made at all.)
  //
  // Private folders never get a chip at all, whatever they hold — this bar is
  // exactly what they exist to stay off. Their contents are hidden too, so
  // they would already come out empty; said explicitly because relying on
  // that would make a chip appear the day the invariant slipped.
  const folderChips = folders
    .filter((folder) => !folder.hidden)
    .map((folder) => ({ folder, bookmarks: bookmarks.filter((b) => b.folderId === folder.id) }));

  // One chip per site rather than one per bookmark: a site with a hundred
  // saved pages used to push every other bookmark off the bar entirely (it
  // clips — there's no wrapping or scrolling here). See lib/bookmarkGroups.ts.
  // Only what nobody filed: anything in a folder is already above.
  const filed = new Set(folders.map((f) => f.id));
  const groups = groupBookmarksBySite(
    bookmarks.filter((b) => !b.folderId || !filed.has(b.folderId)),
  );

  // Whatever the chip stands for: one bookmark, or every bookmark on that
  // site. Hiding is per chip because that is what the user is pointing at.
  function hide(entries: Bookmark[]) {
    void setBookmarksHidden(
      entries.map((b) => b.url),
      true,
    );
  }
  // Whether there is anything hidden to go to: a bookmark or private folder
  // that is hidden, or a password on them. With a password set and not entered
  // the hidden ones are withheld from this list, so the password itself says
  // that they are in use.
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

  const folderOpen = useOverlayOpen(FOLDER_KIND);
  const menuOpen = useOverlayOpen(MENU_KIND);
  const barRef = useRef<HTMLDivElement>(null);

  // Right click on the bar: "New folder…", and on a folder's chip also rename
  // and delete. The page's own context menu has nothing to offer here.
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

  // Closed by a press anywhere else in the chrome, as the other menus are.
  useEffect(() => {
    if (!menuOpen) return;
    const close = () => void hideOverlay();
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menuOpen]);

  // What each chip stands for, in the order they are drawn — the "»" list is
  // built from the ones that did not fit.
  const chipBookmarks: Bookmark[][] = [
    ...folderChips.map((chip) => chip.bookmarks),
    ...groups.map((group) => group.bookmarks),
  ];

  // The bar clips rather than wraps, and chips past its right edge used to be
  // simply cut off — unreachable from here, with nothing to say they were
  // there. The first chip that does not fit, and everything after it, go
  // behind a "»" button at the end of the bar instead, as in every browser.
  const [overflowFrom, setOverflowFrom] = useState<number | null>(null);
  // Changes whenever what the chips say does, so the measurement follows.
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
      // Once something overflows, the "»" button takes room of its own.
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

  // Address-bar star click is one of several ways a bookmark can land here
  // (Ctrl+D, the tab context menu, the bookmarks manager) — watching the
  // list itself for a newly-appeared id catches all of them, same reasoning
  // as AddressBar.tsx's own `justBookmarked` (which only covers the current
  // tab's URL, not every bookmark this bar renders).
  const knownIdsRef = useRef<Set<string> | null>(null);
  const [justAddedId, setJustAddedId] = useState<string | null>(null);

  useEffect(() => {
    const ids = new Set(bookmarks.map((b) => b.id));
    const known = knownIdsRef.current;
    // First run just seeds the baseline — nothing "just appeared" relative
    // to an empty in-memory set that hasn't seen the initial fetch yet.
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
  }, [bookmarks]);

  // A pick inside the folder dropdown happens in the overlay webview, which
  // has no idea which tab is active — it relays the URL here instead.
  //
  // The id comes along so a bookmarklet filed in a folder runs, as it does
  // from the bar itself. With only the URL it went to the address bar as
  // typed text, and `javascript:…` was searched for on the web.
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

  // Closes the dropdown on a click anywhere else in the chrome, matching
  // every other trigger in the toolbar. The chip's own click is exempt so it
  // toggles rather than closing and reopening.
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

  // `folderId` marks a chip that stands for a user-made folder rather than
  // a site: the panel keeps itself current from the bookmark list, and it
  // has to filter that list the same way the chip was built.
  function openFolder(
    group: { site: string; bookmarks: Bookmark[]; folderId?: string; ids?: string[] },
    trigger: HTMLElement,
  ) {
    if (folderOpen) {
      void hideOverlay();
      return;
    }
    const rect = trigger.getBoundingClientRect();
    // Sized to the content up to a cap, past which the list scrolls inside
    // itself — the overlay is a real native window sized before it renders,
    // so it can't measure its own content and grow.
    const height = Math.min(
      // An empty folder still shows one line of text.
      FOLDER_CHROME_PX + Math.max(group.bookmarks.length, 1) * FOLDER_ROW_PX,
      FOLDER_MAX_HEIGHT,
    );
    void showOverlay(
      FOLDER_KIND,
      {
        left: Math.max(8, Math.min(rect.left, window.innerWidth - FOLDER_WIDTH - 8)),
        // A small gap under the bar itself (not just under the chip), the same
        // eight pixels a tab's preview keeps from its tab.
        top: (barRef.current?.getBoundingClientRect().bottom ?? rect.bottom) + OVERLAY_GAP_PX,
        width: FOLDER_WIDTH,
        height,
      },
      { site: group.site, bookmarks: group.bookmarks, folderId: group.folderId, ids: group.ids },
    );
  }

  return (
    <div className={styles.bar} ref={barRef} onContextMenu={openMenu}>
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
          {/* Hiding is per bookmark, so there is nothing to hide in an empty
              folder: its chip goes when the folder does. */}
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

          // A site with one bookmark stays a plain chip — folding a single
          // entry behind a dropdown would only add a click.
          if (single) {
            return (
              // The chip and its remove control are siblings, not nested: a
              // `<button>` inside a `<button>` is invalid HTML, and the inner
              // one was a `<span role="button">` that no keyboard could reach.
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
                    // Ctrl+click opens a new tab, as in every browser; it
                    // used to replace the page in front instead.
                    else if (e.ctrlKey || e.metaKey) void emitTo(windowLabel(), "open-new-tab", { url: single.url });
                    else onNavigate(single.url);
                  }}
                  onAuxClick={(e) => {
                    // Middle click, likewise.
                    if (e.button !== 1 || isBookmarklet(single.url)) return;
                    e.preventDefault();
                    void emitTo(windowLabel(), "open-new-tab", { url: single.url });
                  }}
                  title={single.url}
                >
                  <Favicon url={single.url} size={13} />
                  <span className={styles.chipLabel}>{single.title}</span>
                </button>
                {/* Hide and remove sit side by side deliberately: they read
                    alike but one is reversible and the other is not, so the
                    reversible one is offered first. */}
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
              {/* Hides the whole site at once — "I don't want YouTube on this
                  bar" is the thing being asked for, not ten separate
                  decisions. Individual ones can still be hidden from the
                  hidden page's opposite number, the manager. */}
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
