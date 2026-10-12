import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { displayUrl } from "../lib/url";
import { listen } from "../lib/events";
import {
  ChevronDown,
  ChevronRight,
  Download,
  EyeOff,
  FileUp,
  Folder,
  Globe,
  HeartPulse,
  Library,
  Lock,
  Pencil,
  Plus,
  Search,
  Star,
  Trash2,
  Upload,
} from "lucide-react";
import { useTheme } from "../hooks/useTheme";
import { useBookmarks } from "../lib/bookmarks";
import { groupBookmarksBySite } from "../lib/bookmarkGroups";
import {
  Bookmark,
  BookmarkFolder,
  createBookmarkFolder,
  deleteBookmarkFolder,
  getBookmarkFolders,
  renameBookmarkFolder,
  setBookmarkFolder,
  exportBookmarks,
  importBookmarks,
  importFromBrowser,
  ImportSource,
  listImportSources,
  checkBookmarkLinks,
  LinkCheckResult,
  LinkStatus,
  isBookmarklet,
  removeBookmark,
  removeBookmarks,
  setBookmarkFolderHidden,
  setBookmarksHidden,
  navigateInternal,
} from "../lib/tauriApi";
import { Favicon } from "../components/TabCard/Favicon";
import styles from "./BookmarksPage.module.css";
import { useDialogs } from "../components/Modal/useDialogs";
import { requestBookmarkRename, useBookmarkRename } from "../lib/bookmarkRename";
import { carriesBookmarks, droppedBookmarks, startBookmarkDrag } from "../lib/bookmarkDrag";

import { N_, t, tn } from "../i18n";

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Files whatever it is given into a folder, or out of every folder.
 *
 * A plain `<select>` rather than a drag target: filing eleven videos two at
 * a time is a job for a control that works with one click and a keyboard,
 * and dragging inside a list that regroups itself as you drop is a good way
 * to put a bookmark somewhere you didn't mean. */
/** Hiding takes a bookmark off every list on this page, and with the hidden
 * section behind a password it looked exactly like deleting it. This says
 * where it went. */
const HIDDEN_EVENT = "drift-bookmarks-hidden";
function announceHidden(count: number) {
  window.dispatchEvent(new CustomEvent(HIDDEN_EVENT, { detail: count }));
}

function FolderPicker({
  urls,
  value,
  folders,
  label,
}: {
  urls: string[];
  value: string | null;
  folders: BookmarkFolder[];
  label: string;
}) {
  return (
    <select
      className={styles.folderPicker}
      value={value ?? ""}
      aria-label={label}
      title={label}
      // The row around this is a link; without these, picking a folder would
      // also open the page.
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onChange={(e) => {
        e.preventDefault();
        e.stopPropagation();
        void setBookmarkFolder(urls, e.target.value || null);
      }}
    >
      {/* A `<select>` shows the chosen option's label, so on an unfiled row
          this line *is* what the list says — and "No folder" described the
          state without hinting that the control does anything. Once
          something is filed the label is the folder's name, and this same
          option becomes the way back out. */}
      <option value="">{value ? t("Remove from folder") : t("Add to folder…")}</option>
      {folders.map((folder) => (
        <option key={folder.id} value={folder.id}>
          {folder.name}
        </option>
      ))}
    </select>
  );
}

/** One bookmark row — the same markup whether it stands alone or sits
 * inside an expanded site group. */
function BookmarkRow({
  bookmark,
  folders,
  nested,
}: {
  bookmark: Bookmark;
  folders: BookmarkFolder[];
  nested?: boolean;
}) {
  const label = bookmark.title || hostOf(bookmark.url);
  const bookmarklet = isBookmarklet(bookmark.url);
  // A real link for every ordinary bookmark; only a `javascript:` one drops
  // the `href` and consumes the click, on purpose (see the comment on it
  // below) — not the "anchor as button" antipattern the rule assumes.
  /* eslint-disable jsx-a11y/anchor-is-valid */
  return (
    <a
      className={nested ? `${styles.row} ${styles.rowNested}` : styles.row}
      // Dragged onto a folder in the sidebar to file it there. Said outright:
      // a `javascript:` bookmark has no href, and an anchor without one is not
      // draggable by default.
      draggable
      onDragStart={(e) => startBookmarkDrag(e, [bookmark.url])}
      // A `javascript:` href is never handed to the anchor at all, even
      // though `BookmarksBar.tsx` also intercepts the click before it can
      // fire: this page is a plain webview tab, and clicking a real
      // `javascript:` href executes it in *this document* — the bookmarks
      // manager, on the app's own origin, with the same unrestricted IPC
      // access every internal page has — without ever going through
      // `on_navigation` (WebView2 doesn't raise a navigation event for a
      // `javascript:` URI at all, only http(s) ones do). `run_bookmarklet`
      // exists specifically to run these against a real *web* tab instead;
      // this manager tab is never one, so a bookmarklet clicked here can
      // only be refused, not usefully redirected.
      href={bookmarklet ? undefined : bookmark.url}
      title={bookmarklet ? t("Bookmarklets run from the bookmarks bar on a web page, not from here.") : undefined}
      onClick={
        bookmarklet
          ? (e) => {
              e.preventDefault();
            }
          : undefined
      }
    >
      <Favicon url={bookmark.url} size={16} />
      <span className={styles.rowTitle}>{label}</span>
      <span className={styles.rowUrl} title={bookmark.url}>{displayUrl(bookmark.url)}</span>
      {/* Every row's controls in one right-hand cluster of the same width,
          so they line up down the page instead of landing wherever the title
          before them happened to end. */}
      <span className={styles.rowActions}>
        <FolderPicker
          urls={[bookmark.url]}
          value={bookmark.folderId ?? null}
          folders={folders}
          label={t("Folder for {0}", { 0: label })}
        />
        <button
          type="button"
          className={styles.hide}
          title={t("Rename bookmark")}
          aria-label={t("Rename {0}", { 0: label })}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            requestBookmarkRename(bookmark);
          }}
        >
          <Pencil size={14} strokeWidth={2.25} />
        </button>
        {/* The bar's own eye control, reachable from the manager too: a
            bookmark can be put out of the way from wherever the user happens
            to be looking at it. Bringing one back happens on the hidden page,
            the only place hidden bookmarks are listed. */}
        <button
          type="button"
          className={styles.hide}
          title={t("Hide from the bookmarks bar")}
          aria-label={t("Hide {0} from the bookmarks bar", { 0: label })}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            void setBookmarksHidden([bookmark.url], true).then(() => announceHidden(1));
          }}
        >
          <EyeOff size={14} strokeWidth={2.25} />
        </button>
        <button
          type="button"
          className={styles.remove}
          title={t("Remove bookmark")}
          aria-label={t("Remove bookmark {0}", { 0: label })}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            void removeBookmark(bookmark.url);
          }}
        >
          <Trash2 size={14} strokeWidth={2.25} />
        </button>
      </span>
    </a>
    /* eslint-enable jsx-a11y/anchor-is-valid */
  );
}


const STATUS_COPY: Record<LinkStatus, { label: string; note: string }> = {
  gone: { label: N_("Gone"), note: N_("The server says this page no longer exists.") },
  unreachable: {
    label: N_("No answer"),
    note: N_("Nothing answered – the site may be down, or this machine offline."),
  },
  unclear: {
    label: N_("Needs a look"),
    note: N_("Answered, but with neither “here” nor “gone” – often a login, or a server having a bad day."),
  },
  ok: { label: N_("Fine"), note: "" },
};

/**
 * What a link check found.
 *
 * Only `gone` gets a delete button. That restraint is the whole point of the
 * feature: a bookmark behind a login answers 403 and a site having an outage
 * answers 503, and offering to delete either would quietly destroy exactly
 * the bookmarks most worth keeping. Those are listed, described, and left
 * alone.
 */
function LinkCheckReport({
  results,
  onDismiss,
}: {
  results: LinkCheckResult[];
  onDismiss: () => void;
}) {
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const interesting = results.filter((r) => r.status !== "ok");
  const okCount = results.length - interesting.length;

  if (interesting.length === 0) {
    return (
      <div className={styles.importMessage}>
        {tn(results.length, "Checked {n} bookmark – every one answered.", "Checked {n} bookmarks – every one answered.")}{" "}
        <button type="button" className={styles.actionButton} onClick={onDismiss}>
          {t("Dismiss")}
        </button>
      </div>
    );
  }

  return (
    <div className={styles.importMessage} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div>
        {t("{0} of {1} need attention", { 0: interesting.length, 1: results.length })}
        {okCount > 0 && t(" – the other {0} answered normally", { 0: okCount })}.{" "}
        <button type="button" className={styles.actionButton} onClick={onDismiss}>
          {t("Dismiss")}
        </button>
      </div>

      {interesting.map((result) => (
        <div
          key={result.id}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            opacity: removed.has(result.id) ? 0.45 : 1,
          }}
        >
          <span style={{ minWidth: 88, fontWeight: 500 }}>
            {t(STATUS_COPY[result.status].label)}
            {result.httpStatus !== null && ` ${result.httpStatus}`}
          </span>
          <span
            style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
            title={`${result.url}
${t(STATUS_COPY[result.status].note)}`}
          >
            {result.title || result.url}
          </span>
          {/* Deletion is offered for "gone" only — see this component's own
              note on why the other two are listed but not actionable. */}
          {result.status === "gone" && !removed.has(result.id) && (
            <button
              type="button"
              className={styles.actionButton}
              onClick={() => {
                void removeBookmark(result.url);
                setRemoved((prev) => new Set(prev).add(result.id));
              }}
            >
              <Trash2 size={13} strokeWidth={2.25} />
              {t("Remove")}
            </button>
          )}
          {removed.has(result.id) && <span style={{ opacity: 0.6 }}>{t("Removed")}</span>}
        </div>
      ))}
    </div>
  );
}

export function BookmarksPage() {
  useTheme();
  // Confirmations and the rename box in the page's own style — see useDialogs.
  const dialogs = useDialogs();

  // A row's pencil asks for the rename box here (see lib/bookmarkRename.ts).
  useBookmarkRename(dialogs.prompt);

  const [hiddenNotice, setHiddenNotice] = useState<number | null>(null);
  useEffect(() => {
    let timer: number | undefined;
    const onHidden = (e: Event) => {
      setHiddenNotice((e as CustomEvent<number>).detail);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setHiddenNotice(null), 5000);
    };
    window.addEventListener(HIDDEN_EVENT, onHidden);
    return () => {
      window.removeEventListener(HIDDEN_EVENT, onHidden);
      window.clearTimeout(timer);
    };
  }, []);

  const all = useBookmarks();
  const [query, setQuery] = useState("");
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [linkResults, setLinkResults] = useState<LinkCheckResult[] | null>(null);
  // Hidden bookmarks are not part of this page at all: they were put out of
  // the way, and a manager that lists them anyway makes hiding feel like it
  // did nothing. They are listed — and restored — on their own page,
  // More → Hidden bookmarks.
  const bookmarks = useMemo(() => all.filter((b) => !b.hidden), [all]);
  // Only knowable while the hidden bookmarks are actually being sent to
  // this page: with a password set and not entered they are withheld in
  // Rust, and the sidebar entry simply carries no number.
  const hiddenCount = all.length - bookmarks.length;
  // Which site groups the user has opened. Groups start collapsed: the whole
  // point of grouping is that a site with a hundred bookmarks takes one row
  // until you ask for it.
  const [expandedSites, setExpandedSites] = useState<Set<string>>(new Set());
  // Other browsers on this machine with bookmarks to offer — see
  // bookmarks::chromium_import. Empty (and so invisible) when there are none.
  const [sources, setSources] = useState<ImportSource[]>([]);

  // The user's own folders. Live via their own event, so a folder made or
  // renamed anywhere shows up here without a refetch.
  const [allFolders, setAllFolders] = useState<BookmarkFolder[]>([]);
  useEffect(() => {
    void getBookmarkFolders().then(setAllFolders);
    const unlisten = listen<BookmarkFolder[]>("bookmark-folders-changed", (e) =>
      setAllFolders(e.payload),
    );
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  // Private folders are no more part of this page than hidden bookmarks are —
  // same page, same reasoning (see `bookmarks` above). They are made, filled
  // and emptied on the hidden page; here they simply do not exist, so nothing
  // on this page can file a bookmark into one by accident.
  const folders = useMemo(() => allFolders.filter((f) => !f.hidden), [allFolders]);
  const privateCount = allFolders.length - folders.length;

  const [newFolderName, setNewFolderName] = useState<string | null>(null);
  const [folderError, setFolderError] = useState<string | null>(null);
  // Which folder is currently asking "what should go in here?", and the
  // search inside that picker. Filing from the folder's side is the way
  // people actually think about it — "put these in Music" — and the
  // per-row dropdown alone made that a hunt through the whole list.
  // Which folder the sidebar has open — null is "All bookmarks".
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);

  // Dragging a row (or a site's group) onto the sidebar files it: onto a
  // folder to put it there, onto "All bookmarks" to take it out of its folder.
  // `dragOver` is the entry the pointer is over, for the highlight.
  const [dragOver, setDragOver] = useState<string | null>(null);
  const dropProps = (key: string, folderId: string | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!carriesBookmarks(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setDragOver(key);
    },
    onDragLeave: () => setDragOver((current) => (current === key ? null : current)),
    onDrop: (e: React.DragEvent) => {
      if (!carriesBookmarks(e)) return;
      e.preventDefault();
      setDragOver(null);
      const urls = droppedBookmarks(e);
      if (urls.length > 0) void setBookmarkFolder(urls, folderId);
    },
  });
  const sidebarItemClass = (on: boolean, key: string) =>
    [styles.sidebarItem, on ? styles.sidebarItemOn : "", dragOver === key ? styles.sidebarItemDrop : ""]
      .filter(Boolean)
      .join(" ");
  const [fillingFolder, setFillingFolder] = useState<string | null>(null);
  const [fillQuery, setFillQuery] = useState("");


  async function submitNewFolder(e: FormEvent) {
    e.preventDefault();
    const name = (newFolderName ?? "").trim();
    if (!name) return;
    try {
      // Opens the folder that was just made: someone who types a name is
      // about to put something in it, and this is where they do that.
      const folder = await createBookmarkFolder(name);
      setSelectedFolder(folder.id);
      setNewFolderName(null);
      setFolderError(null);
    } catch (err) {
      setFolderError(typeof err === "string" ? err : t("Couldn’t make that folder."));
    }
  }

  async function renameFolder(folder: BookmarkFolder) {
    const name = await dialogs.prompt(t("Rename folder"), folder.name);
    if (!name || name.trim() === folder.name) return;
    try {
      await renameBookmarkFolder(folder.id, name.trim());
      setFolderError(null);
    } catch (err) {
      setFolderError(typeof err === "string" ? err : t("Couldn’t rename that folder."));
    }
  }

  useEffect(() => {
    void listImportSources()
      .then(setSources)
      .catch(() => {});
  }, []);

  // Importing used to be a button plus a permanent row of "Import from
  // Chrome" chips under the header — two lines of the page, every visit,
  // for something most people do once. It is one menu now: every way in,
  // in one place, and nothing on screen until it is asked for.
  const [importOpen, setImportOpen] = useState(false);
  const importRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!importOpen) return;
    function onClick(e: MouseEvent) {
      if (importRef.current && !importRef.current.contains(e.target as Node)) setImportOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setImportOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [importOpen]);

  function toggleSite(site: string) {
    setExpandedSites((prev) => {
      const next = new Set(prev);
      if (next.has(site)) next.delete(site);
      else next.add(site);
      return next;
    });
  }

  function report(added: number) {
    setImportMessage(
      added > 0
        ? tn(added, "Imported {n} bookmark.", "Imported {n} bookmarks.")
        : t("Nothing new to import – those bookmarks are already here."),
    );
    setTimeout(() => setImportMessage(null), 4000);
  }

  async function handleImport() {
    setImportOpen(false);
    // A file that could not be read used to fail without a word: the promise
    // rejected into nothing and the page just stayed as it was.
    const added = await importBookmarks().catch(() => null);
    if (added === null) {
      setImportMessage(t("Couldn’t read that file."));
      setTimeout(() => setImportMessage(null), 4000);
      return;
    }
    if (added > 0) report(added);
  }

  async function handleImportFrom(source: ImportSource) {
    setImportOpen(false);
    setImportMessage(t("Importing from {browser}…", { browser: source.label }));
    const result = await importFromBrowser(source.id).catch(() => null);
    if (!result) {
      setImportMessage(t("Couldn’t read {browser}.", { browser: source.label }));
      setTimeout(() => setImportMessage(null), 4000);
      return;
    }
    if (result.history === 0) {
      report(result.bookmarks);
      return;
    }
    // Bookmarks and history come across together: say what each brought.
    setImportMessage(
      `${tn(result.bookmarks, "Imported {n} bookmark.", "Imported {n} bookmarks.")} ${tn(
        result.history,
        "{n} history entry.",
        "{n} history entries.",
      )}`,
    );
    setTimeout(() => setImportMessage(null), 5000);
  }

  const searching = query.trim().length > 0;

  const matching = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return bookmarks;
    return bookmarks.filter(
      (b) => b.url.toLowerCase().includes(needle) || b.title.toLowerCase().includes(needle),
    );
  }, [bookmarks, query]);

  // What the sidebar's selection means for the list on the right: a folder's
  // contents, or — with nothing selected — every bookmark, grouped by site
  // the way this page always grouped them.
  //
  // Looked up rather than trusted: a folder can stop being one of this page's
  // folders while it is open ("Make private" is a button on its own toolbar),
  // and an id that no longer names anything here simply means All bookmarks.
  // Everything below keys off this, so the page cannot end up pointing at a
  // folder it can't show.
  const openFolder = folders.find((f) => f.id === selectedFolder) ?? null;
  const filed = useMemo(
    () => (openFolder ? matching.filter((b) => b.folderId === openFolder.id) : []),
    [matching, openFolder],
  );
  const groups = useMemo(
    () => (openFolder ? [] : groupBookmarksBySite(matching)),
    [matching, openFolder],
  );

  const matchCount = openFolder
    ? filed.length
    : groups.reduce((n, g) => n + g.bookmarks.length, 0);

  // Live counts for the sidebar, so a folder says how full it is without
  // being opened.
  const countFor = (folderId: string) => bookmarks.filter((b) => b.folderId === folderId).length;

  return (
    <div className={styles.page}>
      {dialogs.dialog}
      <div className={styles.header}>
        <h1 className={styles.title}>{t("Bookmarks")}</h1>

        <div className={styles.searchPill}>
          <Search size={14} strokeWidth={2.25} className={styles.searchIcon} />
          <input
            className={styles.searchInput}
            type="text"
            spellCheck={false}
            placeholder={t("Search bookmarks")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        {/* One "Import" with everything under it: a file, or any browser
            found installed on this machine, each with the number of
            bookmarks it is offering. */}
        <div className={styles.importMenu} ref={importRef}>
          <button
            className={styles.actionButton}
            aria-expanded={importOpen}
            aria-haspopup="menu"
            onClick={() => setImportOpen((open) => !open)}
          >
            <Upload size={13} strokeWidth={2.25} />
            {t("Import")}
            <ChevronDown size={12} strokeWidth={2.5} />
          </button>
          {importOpen && (
            <div className={styles.menu} role="menu">
              <button
                type="button"
                role="menuitem"
                className={styles.menuItem}
                onClick={() => void handleImport()}
              >
                <FileUp size={14} strokeWidth={2.25} />
                {t("From an HTML file…")}
              </button>
              {sources.length > 0 && <div className={styles.menuLabel}>{t("From another browser")}</div>}
              {sources.map((source) => (
                <button
                  key={source.id}
                  type="button"
                  role="menuitem"
                  className={styles.menuItem}
                  onClick={() => void handleImportFrom(source)}
                >
                  <Globe size={14} strokeWidth={2.25} />
                  {source.label}
                  <span className={styles.importCount}>{source.count}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <button
          className={styles.actionButton}
          title={t("Request every bookmark and report the ones that are gone")}
          disabled={checking || all.length === 0}
          onClick={() => {
            setChecking(true);
            setLinkResults(null);
            void checkBookmarkLinks()
              .then(setLinkResults)
              .finally(() => setChecking(false));
          }}
        >
          <HeartPulse size={13} strokeWidth={2.25} />
          {checking ? t("Checking…") : t("Check links")}
        </button>
        <button
          className={styles.actionButton}
          // Counts every bookmark, not just the listed ones: an export
          // contains the hidden ones too, so a profile whose bookmarks are
          // all hidden still has something to export.
          onClick={() => void exportBookmarks()}
          disabled={all.length === 0}
        >
          <Download size={13} strokeWidth={2.25} />
          {t("Export")}
        </button>
      </div>

      {importMessage && <div className={styles.importMessage}>{importMessage}</div>}

      {linkResults && <LinkCheckReport results={linkResults} onDismiss={() => setLinkResults(null)} />}

      {/* Folders down the left, contents on the right — the shape every
          file manager and mail client uses, and the reason this replaced
          folders-as-rows: mixed into the list, a folder looked like just
          another site group and there was nowhere obvious to make one. */}
      <div className={styles.layout}>
        <aside className={styles.sidebar}>
          {/* Views first, folders last.
              "All bookmarks" and "Hidden" are the two ways to look at the
              whole library — everything on the bar, and everything taken off
              it — so they sit together at the top, in that order, and stay
              where they are. The folders are the part that grows, so they go
              underneath and grow downwards into the empty space.

              This is the fix for a sidebar where the folder list sat *between*
              the two views: "Hidden" then moved down the page every time a
              folder was made, which is why it never seemed to have a place of
              its own. It also cost three uppercase headings to separate four
              rows — more scaffolding than library. */}
          <button
            type="button"
            className={sidebarItemClass(openFolder === null, "all")}
            onClick={() => setSelectedFolder(null)}
            // A bookmark dropped here leaves its folder.
            {...dropProps("all", null)}
          >
            <Library size={14} strokeWidth={2.25} />
            <span className={styles.sidebarLabel}>{t("All bookmarks")}</span>
            <span className={styles.sidebarCount}>{bookmarks.length}</span>
          </button>

          {/* The hidden bookmarks used to be reachable only from the More
              menu, which is an odd place for a view of the bookmarks — this
              is where someone looking for a bookmark already is.

              Navigates this tab rather than opening another: it is a section
              of the bookmarks, and the page it goes to has its own way back. */}
          <a
            className={styles.sidebarItem}
            href="hidden.html"
            onClick={(e) => {
              e.preventDefault();
              void navigateInternal("hidden");
            }}
          >
            <Lock size={14} strokeWidth={2.25} />
            <span className={styles.sidebarLabel}>{t("Hidden")}</span>
            {hiddenCount > 0 && <span className={styles.sidebarCount}>{hiddenCount}</span>}
          </a>

          {/* How many private folders are waiting over there — the only trace
              of them on this page, and only when there are any. With a
              password set and not entered there are none to count, which is
              the point. Said here, under the door they are behind, rather
              than at the bottom of the sidebar where it read as a footnote to
              the folders instead. */}
          {privateCount > 0 && (
            <p className={styles.sidebarNote}>
              {tn(privateCount, "{n} private folder, kept on that page.", "{n} private folders, kept on that page.")}
            </p>
          )}

          {/* The one heading left. It earns its place: below it the sidebar
              stops being a fixed set of views and becomes a list the user
              built, and the way to add to that list belongs on the same line
              rather than as another item pretending to be a folder. */}
          <div className={styles.sidebarSection}>
            <span className={styles.sidebarTitle}>{t("Folders")}</span>
            <button
              type="button"
              className={styles.sidebarAdd}
              title={t("Make a folder to sort bookmarks into")}
              aria-label={t("New folder")}
              disabled={newFolderName !== null}
              onClick={() => setNewFolderName("")}
            >
              <Plus size={14} strokeWidth={2.5} />
            </button>
          </div>

          {folders.map((folder) => (
            <button
              key={folder.id}
              type="button"
              className={sidebarItemClass(openFolder?.id === folder.id, folder.id)}
              onClick={() => setSelectedFolder(folder.id)}
              title={folder.name}
              {...dropProps(folder.id, folder.id)}
            >
              <Folder size={14} strokeWidth={2.25} />
              <span className={styles.sidebarLabel}>{folder.name}</span>
              <span className={styles.sidebarCount}>{countFor(folder.id)}</span>
            </button>
          ))}

          {/* Said out loud rather than left as a blank gap: the sidebar's
              empty state is where someone learns folders exist at all — and
              where the "+" above is explained, since an icon on its own
              teaches nobody anything. */}
          {folders.length === 0 && newFolderName === null && (
            <p className={styles.sidebarNote}>
              {t("No folders yet. Use + to keep bookmarks together under a name of your own.")}
            </p>
          )}

          {newFolderName !== null && (
            <form className={styles.sidebarForm} onSubmit={submitNewFolder}>
              <input
                className={styles.folderInput}
                autoFocus
                placeholder={t("Folder name")}
                value={newFolderName}
                onChange={(e) => {
                  setNewFolderName(e.target.value);
                  setFolderError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setNewFolderName(null);
                }}
              />
              <div className={styles.sidebarFormActions}>
                <button
                  type="submit"
                  className={styles.actionButton}
                  disabled={!newFolderName.trim()}
                >
                  {t("Create")}
                </button>
                <button
                  type="button"
                  className={styles.actionButton}
                  onClick={() => {
                    setNewFolderName(null);
                    setFolderError(null);
                  }}
                >
                  {t("Cancel")}
                </button>
              </div>
            </form>
          )}

          {folderError && <div className={styles.folderError}>{folderError}</div>}
        </aside>

        <div className={styles.content}>
          {/* The list on the right always says what it is, not only when a
              folder is open. Without this line, "All bookmarks" and "the
              three things that matched what I typed" were the same
              unlabelled list of rows. */}
          {!openFolder && all.length > 0 && (
            <div className={styles.folderBar}>
              <Library size={16} strokeWidth={2.25} className={styles.folderIcon} />
              <span className={styles.folderName}>
                {searching ? t("Matching “{0}”", { 0: query.trim() }) : t("All bookmarks")}
              </span>
              <span className={styles.groupCount}>{matchCount}</span>
              <span className={styles.folderHint}>
                {searching
                  ? t("Grouped by site, opened as you search.")
                  : t("Grouped by the site they point at. Open a group to file its bookmarks.")}
              </span>
            </div>
          )}

          {all.length === 0 && (
            <div className={styles.empty}>
              <Star size={22} strokeWidth={1.75} />
              {t("No bookmarks yet – click the star in the address bar to add one.")}
            </div>
          )}

          {/* There *are* bookmarks, they are just all hidden — a fact about
              this page rather than about the profile, so it says where they
              went instead of "no bookmarks yet". */}
          {all.length > 0 && bookmarks.length === 0 && (
            <div className={styles.empty}>
              <EyeOff size={22} strokeWidth={1.75} />
              {t("Every bookmark is hidden from the bar. They are listed under More → Hidden bookmarks.")}
            </div>
          )}

          {/* The open folder's own toolbar: what can be done to the folder
              itself, kept off the rows that are merely in it. */}
          {openFolder && (
            <div className={styles.folderBar}>
              <Folder size={16} strokeWidth={2.25} className={styles.folderIcon} />
              <span className={styles.folderName}>{openFolder.name}</span>
              <span className={styles.groupCount}>{countFor(openFolder.id)}</span>
              <button
                type="button"
                className={styles.folderAddButton}
                title={t("Put bookmarks into “{0}”", { 0: openFolder.name })}
                onClick={() => {
                  setFillQuery("");
                  setFillingFolder((open) => (open === openFolder.id ? null : openFolder.id));
                }}
              >
                <Plus size={13} strokeWidth={2.5} />
                {t("Add bookmarks")}
              </button>
              <button
                type="button"
                className={styles.hide}
                title={t("Rename “{0}”", { 0: openFolder.name })}
                aria-label={t("Rename folder {0}", { 0: openFolder.name })}
                onClick={() => void renameFolder(openFolder)}
              >
                <Pencil size={14} strokeWidth={2.25} />
              </button>
              {/* Turns the whole folder private in one move — it moves to the
                  hidden page and takes its bookmarks off the bar with it.
                  Asks first, because it is the one button here that changes
                  where a pile of bookmarks can be found. */}
              <button
                type="button"
                className={styles.hide}
                title={t("Make “{0}” private", { 0: openFolder.name })}
                aria-label={t("Make folder {0} private", { 0: openFolder.name })}
                onClick={async () => {
                  const count = countFor(openFolder.id);
                  const confirmed = await dialogs.confirm(
                    count === 0
                      ? t("Make “{name}” a private folder? It moves to the hidden bookmarks page. Nothing is deleted, and you can make it an ordinary folder again from there.", { name: openFolder.name })
                      : tn(count, "Make “{name}” a private folder? It moves to the hidden bookmarks page, and its {n} bookmark comes off the bookmarks bar. Nothing is deleted, and you can make it an ordinary folder again from there.", "Make “{name}” a private folder? It moves to the hidden bookmarks page, and its {n} bookmarks come off the bookmarks bar. Nothing is deleted, and you can make it an ordinary folder again from there.", { name: openFolder.name }),
                  );
                  if (confirmed) {
                    setSelectedFolder(null);
                    void setBookmarkFolderHidden(openFolder.id, true).catch((err) =>
                      setFolderError(
                        typeof err === "string" ? err : t("Couldn’t make that folder private."),
                      ),
                    );
                  }
                }}
              >
                <Lock size={14} strokeWidth={2.25} />
              </button>
              {/* Deletes the folder, never its contents — they go back to
                  being grouped by site. Said in the prompt, because "delete"
                  next to a list of bookmarks reads as deleting them. */}
              <button
                type="button"
                className={styles.remove}
                title={t("Delete the folder “{0}”", { 0: openFolder.name })}
                aria-label={t("Delete folder {0}", { 0: openFolder.name })}
                onClick={async () => {
                  const count = countFor(openFolder.id);
                  const confirmed = await dialogs.confirm(
                    count === 0
                      ? t("Delete the folder “{name}”?", { name: openFolder.name })
                      : tn(count, "Delete the folder “{name}”? The {n} bookmark in it stays – it goes back to being grouped by site.", "Delete the folder “{name}”? The {n} bookmarks in it stay – they go back to being grouped by site.", { name: openFolder.name }),
                  );
                  if (confirmed) {
                    void deleteBookmarkFolder(openFolder.id);
                    setSelectedFolder(null);
                  }
                }}
              >
                <Trash2 size={14} strokeWidth={2.25} />
              </button>
            </div>
          )}

          {openFolder && fillingFolder === openFolder.id && (
            <div className={styles.folderAdd}>
              <input
                className={styles.folderInput}
                autoFocus
                placeholder={t("Search bookmarks to put in “{0}”", { 0: openFolder.name })}
                value={fillQuery}
                onChange={(e) => setFillQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setFillingFolder(null);
                }}
              />
              <div className={styles.folderAddList}>
                {(() => {
                  const needle = fillQuery.trim().toLowerCase();
                  // Everything not already in this folder — including what
                  // sits in another one, since moving between folders is the
                  // same action as filing.
                  const candidates = bookmarks
                    .filter((b) => b.folderId !== openFolder.id)
                    .filter(
                      (b) =>
                        !needle ||
                        b.title.toLowerCase().includes(needle) ||
                        b.url.toLowerCase().includes(needle),
                    );
                  if (candidates.length === 0) {
                    return (
                      <div className={styles.folderEmpty}>
                        {bookmarks.length === 0
                          ? t("No bookmarks to file yet.")
                          : t("Everything matching is already in this folder.")}
                      </div>
                    );
                  }
                  // Capped: this is a picker, not a second copy of the list —
                  // narrowing by name is what the box above is for.
                  return candidates.slice(0, 40).map((candidate) => (
                    <button
                      type="button"
                      key={candidate.id}
                      className={styles.folderAddRow}
                      onClick={() => void setBookmarkFolder([candidate.url], openFolder.id)}
                    >
                      <Plus size={13} strokeWidth={2.5} className={styles.folderAddPlus} />
                      <Favicon url={candidate.url} size={14} />
                      <span className={styles.folderAddTitle}>
                        {candidate.title || hostOf(candidate.url)}
                      </span>
                      <span className={styles.folderAddUrl}>{hostOf(candidate.url)}</span>
                    </button>
                  ));
                })()}
              </div>
              <button
                type="button"
                className={styles.actionButton}
                onClick={() => setFillingFolder(null)}
              >
                {t("Done")}
              </button>
            </div>
          )}

          {openFolder && filed.length === 0 && fillingFolder !== openFolder.id && (
            <div className={styles.empty}>
              <Folder size={22} strokeWidth={1.75} />
              {t("Nothing in “")}{openFolder.name}{t("” yet – use “Add bookmarks” above, or the folder box on any row under All bookmarks.")}
            </div>
          )}

          {!openFolder && bookmarks.length > 0 && matchCount === 0 && (
            <div className={styles.empty}>{t("No matching bookmarks.")}</div>
          )}

          <div className={styles.list}>
            {/* An open folder is a plain list: it is already one group, and
                folding it inside itself would be a second lid on the same
                box. */}
            {openFolder &&
              filed.map((bookmark) => (
                <BookmarkRow key={bookmark.id} bookmark={bookmark} folders={folders} />
              ))}

            {groups.map((group) => {
              // A site with a single bookmark is just a row — wrapping one
              // entry in a collapsible group is pure ceremony.
              if (group.bookmarks.length === 1) {
                return (
                  <BookmarkRow
                    key={group.bookmarks[0].id}
                    bookmark={group.bookmarks[0]}
                    folders={folders}
                  />
                );
              }
              // While searching, groups open themselves: hiding matches
              // behind a closed group would make the search look like it
              // found nothing.
              const expanded = searching || expandedSites.has(group.site);
              const urls = group.bookmarks.map((b) => b.url);
              return (
                <div key={group.site} className={styles.group}>
                  {/* A row of controls, so the header is a flex container
                      rather than one big button: a `<button>` cannot contain
                      another interactive element. */}
                  <div
                    className={styles.groupHeaderRow}
                    // A whole site's worth at once, onto a folder in the sidebar.
                    draggable
                    onDragStart={(e) => startBookmarkDrag(e, urls)}
                  >
                    <button
                      type="button"
                      className={styles.groupHeader}
                      aria-expanded={expanded}
                      onClick={() => toggleSite(group.site)}
                    >
                      <ChevronRight
                        size={14}
                        strokeWidth={2.25}
                        className={
                          expanded ? `${styles.chevron} ${styles.chevronOpen}` : styles.chevron
                        }
                      />
                      <Favicon url={group.bookmarks[0].url} size={16} />
                      <span className={styles.groupSite}>{group.site}</span>
                      <span className={styles.groupCount}>{group.bookmarks.length}</span>
                    </button>
                    {/* The same cluster, in the same place, as on a single
                        row — a group header is a row that stands for several,
                        and its controls should not have to be looked for. */}
                    <span className={styles.rowActions}>
                      {/* Files the whole site in one go — the fast path when
                          every bookmark on a site belongs in the same folder.
                          Splitting a site between folders is done row by row
                          inside it. */}
                      <FolderPicker
                        urls={urls}
                        value={null}
                        folders={folders}
                        label={t("Folder for all {0} bookmarks", { 0: group.site })}
                      />
                      {/* The whole site at once, matching how the bar hides
                          it: one chip, one click. */}
                      <button
                        type="button"
                        className={styles.hide}
                        title={t("Hide {0} from the bookmarks bar", { 0: group.site })}
                        aria-label={t("Hide {0} bookmarks on {1} from the bar", { 0: group.bookmarks.length, 1: group.site })}
                        onClick={() => void setBookmarksHidden(urls, true).then(() => announceHidden(urls.length))}
                      >
                        <EyeOff size={14} strokeWidth={2.25} />
                      </button>
                      {/* Asks first, unlike the per-row delete: this throws
                          away several bookmarks at once, and in a collapsed
                          group they are not even on screen. */}
                      <button
                        type="button"
                        className={styles.remove}
                        title={t("Delete all {0} bookmarks", { 0: group.site })}
                        aria-label={t("Delete all {0} bookmarks on {1}", { 0: group.bookmarks.length, 1: group.site })}
                        onClick={async () => {
                          const count = group.bookmarks.length;
                          const confirmed = await dialogs.confirm(
                            tn(count, "Delete {n} bookmark on {site}? This cannot be undone.", "Delete {n} bookmarks on {site}? This cannot be undone.", { site: group.site }),
                          );
                          if (confirmed) void removeBookmarks(urls);
                        }}
                      >
                        <Trash2 size={14} strokeWidth={2.25} />
                      </button>
                    </span>
                  </div>
                  {expanded &&
                    group.bookmarks.map((bookmark) => (
                      <BookmarkRow key={bookmark.id} bookmark={bookmark} folders={folders} nested />
                    ))}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {hiddenNotice !== null && (
        <div className={styles.toast} role="status">
          <span>
            {tn(hiddenNotice, "{n} bookmark moved to Hidden", "{n} bookmarks moved to Hidden")}
          </span>
          <button type="button" className={styles.toastAction} onClick={() => void navigateInternal("hidden")}>
            {t("Open")}
          </button>
        </div>
      )}
    </div>
  );
}
