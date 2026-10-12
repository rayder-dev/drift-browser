import { FormEvent, useEffect, useState } from "react";
import { displayUrl } from "../lib/url";
import { listen } from "../lib/events";
import {
  ArrowLeft,
  ChevronRight,
  EyeOff,
  Folder,
  FolderLock,
  FolderPlus,
  Lock,
  LockOpen,
  Pencil,
  Trash2,
  Undo2,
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
  getHiddenLockStatus,
  HiddenLockStatus,
  lockHiddenBookmarks,
  removeBookmark,
  removeBookmarks,
  renameBookmarkFolder,
  setBookmarkFolder,
  setBookmarkFolderHidden,
  setBookmarksHidden,
  resetHiddenBookmarks,
  navigateInternal,
  setHiddenLockPassword,
  unlockHiddenBookmarks,
  isBookmarklet,
} from "../lib/tauriApi";
import { Favicon } from "../components/TabCard/Favicon";
import styles from "./HiddenPage.module.css";
import { useDialogs } from "../components/Modal/useDialogs";
import { requestBookmarkRename, useBookmarkRename } from "../lib/bookmarkRename";
import { t, tn } from "../i18n";

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function restore(bookmarks: Bookmark[]) {
  void setBookmarksHidden(
    bookmarks.map((b) => b.url),
    false,
  );
}

/** What stands in for the whole page while a password is set and hasn't been
 * entered this session. There is nothing else on screen because there is
 * nothing else to show: the hidden bookmarks were never sent to this page. */
function LockScreen() {
  const [password, setPassword] = useState("");
  const [wrong, setWrong] = useState(false);
  const [resetting, setResetting] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!password) return;
    const ok = await unlockHiddenBookmarks(password);
    // A wrong password clears the field but keeps the page exactly as it
    // was — no lockout, no counter. This guards a page from a passer-by,
    // and pretending otherwise would only lock out the owner.
    setWrong(!ok);
    setPassword("");
  }

  return (
    <form className={styles.lockScreen} onSubmit={submit}>
      <Lock size={26} strokeWidth={1.75} />
      <h1 className={styles.lockTitle}>{t("Hidden bookmarks are locked")}</h1>
      <p className={styles.lockNote}>{t("Enter the password to see them.")}</p>
      <input
        className={styles.lockInput}
        type="password"
        autoFocus
        value={password}
        placeholder={t("Password")}
        onChange={(e) => {
          setPassword(e.target.value);
          setWrong(false);
        }}
      />
      {wrong && <span className={styles.lockError}>{t("That password isn’t right.")}</span>}
      <button type="submit" className={styles.lockSubmit} disabled={!password}>
        {t("Unlock")}
      </button>

      {/* A forgotten password used to leave this page shut for good. The way
          out deletes what was hidden rather than revealing it (see
          `reset_hidden_bookmarks`), and says so before doing anything. */}
      {resetting ? (
        <div className={styles.lockReset}>
          <p className={styles.lockNote}>
            {t("This deletes every hidden bookmark and private folder, then removes the password. It cannot be undone.")}
          </p>
          <div className={styles.lockResetActions}>
            <button
              type="button"
              className={styles.lockResetConfirm}
              onClick={() => void resetHiddenBookmarks()}
            >
              {t("Delete and reset")}
            </button>
            <button type="button" className={styles.lockResetCancel} onClick={() => setResetting(false)}>
              {t("Cancel")}
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className={styles.lockForgot} onClick={() => setResetting(true)}>
          {t("Forgot the password?")}
        </button>
      )}
    </form>
  );
}

/** Sets, changes or clears the password, in place at the top of the page.
 *
 * The current password is asked for whenever one exists — otherwise anyone
 * who found the page already unlocked could change the password to one its
 * owner doesn't know, or lift it entirely. */
function PasswordForm({
  enabled,
  mode,
  onDone,
}: {
  enabled: boolean;
  mode: "change" | "remove";
  onDone: () => void;
}) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const removing = mode === "remove";

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!removing && next !== confirm) {
      setError(t("Those two don’t match."));
      return;
    }
    try {
      // Removing sends no new password at all, which is what clears the
      // lock; the current one is still required, so nobody who merely found
      // the page open can lift it.
      await setHiddenLockPassword(enabled ? current : null, removing ? null : next || null);
      onDone();
    } catch (err) {
      setError(typeof err === "string" ? err : t("Couldn’t change the password."));
    }
  }

  return (
    <form className={styles.passwordForm} onSubmit={submit}>
      {enabled && (
        <input
          className={styles.lockInput}
          type="password"
          autoFocus
          placeholder={t("Current password")}
          value={current}
          onChange={(e) => {
            setCurrent(e.target.value);
            setError(null);
          }}
        />
      )}
      {!removing && (
        <>
          <input
            className={styles.lockInput}
            type="password"
            autoFocus={!enabled}
            placeholder={t("New password")}
            value={next}
            onChange={(e) => {
              setNext(e.target.value);
              setError(null);
            }}
          />
          <input
            className={styles.lockInput}
            type="password"
            placeholder={t("Repeat new password")}
            value={confirm}
            onChange={(e) => {
              setConfirm(e.target.value);
              setError(null);
            }}
          />
        </>
      )}
      {error && <span className={styles.lockError}>{error}</span>}
      <div className={styles.passwordActions}>
        <button
          type="submit"
          className={removing ? styles.dangerSubmit : styles.lockSubmit}
          disabled={enabled && !current}
        >
          {removing ? t("Remove password") : t("Save")}
        </button>
        <button type="button" className={styles.headerButton} onClick={onDone}>
          {t("Cancel")}
        </button>
      </div>
      {removing ? (
        <p className={styles.lockNote}>
          {t("This page will open without asking for anything, and the hidden bookmarks come back to the manager and the address bar. They stay hidden from the bookmarks bar – removing the password doesn’t unhide anything.")}
        </p>
      ) : (
        // Said plainly rather than buried: this hides a page, it does not
        // encrypt anything, and a password nobody can recover is a password
        // worth writing down somewhere safe.
        <p className={styles.lockNote}>
          {t("Keeps these bookmarks off the browser’s own pages. It doesn’t encrypt them – anyone with access to this computer’s files can still read them. There is no way to recover a forgotten password.")}
        </p>
      )}
    </form>
  );
}

/** Files hidden bookmarks into a folder, or out of one — the same control
 * the bookmarks manager uses, on the same folders. Hiding and filing are
 * different questions ("off the bar" versus "which pile"), so a bookmark can
 * be both, and this page is the only place the hidden ones can be sorted.
 *
 * The two kinds of folder are separated rather than mixed: a private folder
 * only exists on this page, an ordinary one is listed in the manager and on
 * the bar, and which one you are filing into is the whole difference. */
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
  const privateFolders = folders.filter((f) => f.hidden);
  const openFolders = folders.filter((f) => !f.hidden);
  return (
    <select
      className={styles.folderPicker}
      value={value ?? ""}
      aria-label={label}
      title={label}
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
      <option value="">{value ? t("Remove from folder") : t("Add to folder…")}</option>
      {privateFolders.length > 0 && (
        <optgroup label={t("Private folders")}>
          {privateFolders.map((folder) => (
            <option key={folder.id} value={folder.id}>
              {folder.name}
            </option>
          ))}
        </optgroup>
      )}
      {openFolders.length > 0 && (
        <optgroup label={t("Folders")}>
          {openFolders.map((folder) => (
            <option key={folder.id} value={folder.id}>
              {folder.name}
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
}

/** One hidden bookmark — the same markup whether it stands alone or sits
 * inside an expanded site group. */
function Row({
  bookmark,
  folders,
  nested,
}: {
  bookmark: Bookmark;
  folders: BookmarkFolder[];
  nested?: boolean;
}) {
  const label = bookmark.title || hostOf(bookmark.url);
  return (
    <a
      className={nested ? `${styles.row} ${styles.rowNested}` : styles.row}
      // Never a `javascript:` href: a click would run it in this page, on the
      // app's own origin. See BookmarksPage.
      href={isBookmarklet(bookmark.url) ? undefined : bookmark.url}
    >
      <Favicon url={bookmark.url} size={16} />
      <span className={styles.rowTitle}>{label}</span>
      <span className={styles.rowUrl} title={bookmark.url}>{displayUrl(bookmark.url)}</span>
      <FolderPicker
        urls={[bookmark.url]}
        value={bookmark.folderId ?? null}
        folders={folders}
        label={t("Folder for {0}", { 0: label })}
      />
      <button
        type="button"
        className={styles.iconButton}
        title={t("Rename bookmark")}
        aria-label={t("Rename {0}", { 0: label })}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          requestBookmarkRename(bookmark);
        }}
      >
        <Pencil size={13} strokeWidth={2.25} />
      </button>
      <button
        type="button"
        className={styles.restore}
        title={t("Show on the bookmarks bar again")}
        aria-label={t("Restore {0}", { 0: label })}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          restore([bookmark]);
        }}
      >
        <Undo2 size={13} strokeWidth={2.25} />
        {t("Restore")}
      </button>
      {/* Deleting for real, the same as the bookmarks manager's own row
          button — hiding is where the caution belongs, and a hidden
          bookmark you have decided against should not have to be restored
          first just to be thrown away. */}
      <button
        type="button"
        className={styles.remove}
        title={t("Delete bookmark")}
        aria-label={t("Delete bookmark {0}", { 0: label })}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          void removeBookmark(bookmark.url);
        }}
      >
        <Trash2 size={13} strokeWidth={2.25} />
      </button>
    </a>
  );
}

/** The other side of the bookmarks bar's hide button: every bookmark taken
 * off that bar, with the one action that matters — putting it back.
 *
 * Grouped by site through the same `groupBookmarksBySite` the bar and the
 * bookmarks manager use, so a site's bookmarks are bucketed identically
 * everywhere: hiding the `youtube.com` chip puts ten bookmarks here, and
 * they arrive as one `youtube.com` row that restores as one chip again.
 *
 * Deliberately does nothing else. This is not a second bookmarks manager: a
 * hidden bookmark is still in the manager, still found by the address bar
 * and still in an export, so "open" and "restore" are all this page owes.
 * It exists so that hiding never means losing track of something. */
export function HiddenPage() {
  useTheme();
  // Confirmations and the rename box in the page's own style — see useDialogs.
  const dialogs = useDialogs();
  // A row's pencil asks for the rename box here (see lib/bookmarkRename.ts).
  useBookmarkRename(dialogs.prompt);

  // Live via the "bookmarks-changed" event, so restoring one row updates the
  // list under it without a refetch here. While a password is set and not
  // entered, hidden bookmarks never reach this page at all — the filtering
  // happens in Rust (see commands/bookmarks.rs), so what arrives here is
  // simply empty rather than secretly present.
  const hidden = useBookmarks().filter((b) => b.hidden);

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

  // Private folders belong to this page: made here, filled here, listed
  // nowhere else. Shown even when empty — unlike the ordinary folders below,
  // there is no other page where an empty one could be seen, and a folder
  // that vanished until something was put in it would be impossible to fill.
  const privateGroups = folders
    .filter((folder) => folder.hidden)
    .map((folder) => ({ folder, bookmarks: hidden.filter((b) => b.folderId === folder.id) }));

  // Ordinary folders that happen to hold something hidden. This page answers
  // "what did I take off the bar?", so an empty one here would be a row about
  // nothing — the manager is where those folders are kept and made.
  const folderGroups = folders
    .filter((folder) => !folder.hidden)
    .map((folder) => ({ folder, bookmarks: hidden.filter((b) => b.folderId === folder.id) }))
    .filter((group) => group.bookmarks.length > 0);

  const known = new Set(folders.map((f) => f.id));
  const groups = groupBookmarksBySite(
    hidden.filter((b) => !b.folderId || !known.has(b.folderId)),
  );

  const [lock, setLock] = useState<HiddenLockStatus | null>(null);
  useEffect(() => {
    // Asks on *every* open, not once per browser run: closing the lock as
    // this page mounts means a password entered an hour ago in another tab
    // doesn't hand the next person a page already open. It also re-hides
    // the bookmarks everywhere else at the same time, since the lock is one
    // piece of state — which is the honest reading of "always ask".
    void getHiddenLockStatus().then(async (status) => {
      if (status.enabled && status.unlocked) {
        await lockHiddenBookmarks();
        setLock({ ...status, unlocked: false });
        return;
      }
      setLock(status);
    });
    const unlisten = listen<HiddenLockStatus>("hidden-lock-changed", (e) => setLock(e.payload));
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  // Which password form is open, if any — setting/changing one, or lifting
  // it entirely.
  const [passwordMode, setPasswordMode] = useState<"change" | "remove" | null>(null);

  // Groups start collapsed: the whole point of grouping is that a site with
  // ten hidden pages takes one row until you ask for more.
  const [expandedSites, setExpandedSites] = useState<Set<string>>(new Set());

  // Making a private folder, from this page and only this page.
  const [newFolderName, setNewFolderName] = useState<string | null>(null);
  const [folderError, setFolderError] = useState<string | null>(null);

  async function submitNewFolder(e: FormEvent) {
    e.preventDefault();
    const name = (newFolderName ?? "").trim();
    if (!name) return;
    try {
      const folder = await createBookmarkFolder(name, true);
      // Opened straight away: it is empty, and the thing to do next is put
      // something in it, which happens inside the group.
      setExpandedSites((prev) => new Set(prev).add(folder.id));
      setNewFolderName(null);
      setFolderError(null);
    } catch (err) {
      setFolderError(typeof err === "string" ? err : t("Couldn’t make that folder."));
    }
  }

  async function renameFolder(folder: BookmarkFolder) {
    const name = await dialogs.prompt(t("Rename private folder"), folder.name);
    if (!name || name.trim() === folder.name) return;
    try {
      await renameBookmarkFolder(folder.id, name.trim());
      setFolderError(null);
    } catch (err) {
      setFolderError(typeof err === "string" ? err : t("Couldn’t rename that folder."));
    }
  }

  function toggleSite(site: string) {
    setExpandedSites((prev) => {
      const next = new Set(prev);
      if (next.has(site)) next.delete(site);
      else next.add(site);
      return next;
    });
  }

  // Nothing at all until the lock's state is known: rendering the list for
  // one frame and then replacing it with a lock screen would show exactly
  // what the lock exists to withhold.
  if (lock === null) return <div className={styles.page} />;
  if (lock.enabled && !lock.unlocked) {
    return (
      <div className={styles.page}>
        <div className={styles.header}>
          <a
            className={styles.back}
            href="bookmarks.html"
            onClick={(e) => {
              e.preventDefault();
              void navigateInternal("bookmarks");
            }}
          >
            <ArrowLeft size={14} strokeWidth={2.25} />
            {t("Bookmarks")}
          </a>
        </div>
        <LockScreen />
      </div>
    );
  }

  return (
    <div className={styles.page}>
      {dialogs.dialog}
      <div className={styles.header}>
        {/* This page is reached from the bookmarks manager's sidebar, in the
            same tab — so it owes a way back rather than leaving the browser
            Back button as the only exit. */}
        <a
            className={styles.back}
            href="bookmarks.html"
            onClick={(e) => {
              e.preventDefault();
              void navigateInternal("bookmarks");
            }}
          >
          <ArrowLeft size={14} strokeWidth={2.25} />
          {t("Bookmarks")}
        </a>
        <h1 className={styles.title}>{t("Hidden bookmarks")}</h1>
        <span className={styles.subtitle}>
          {t("Kept off the bookmarks bar rather than deleted – still in the manager, still found by the address bar.")}
        </span>
        {passwordMode === null && (
          <div className={styles.headerActions}>
            {/* Closing the lock again without leaving the page: the reason to
                have a password at all is usually someone about to borrow the
                machine. */}
            {lock.enabled && (
              <button
                type="button"
                className={styles.headerButton}
                onClick={() => void lockHiddenBookmarks()}
              >
                <Lock size={13} strokeWidth={2.25} />
                {t("Lock now")}
              </button>
            )}
            <button
              type="button"
              className={styles.headerButton}
              onClick={() => setPasswordMode("change")}
            >
              {lock.enabled ? <Lock size={13} strokeWidth={2.25} /> : <LockOpen size={13} strokeWidth={2.25} />}
              {lock.enabled ? t("Change password") : t("Set a password")}
            </button>
            {/* Its own button rather than "change it to nothing": taking the
                password off is a thing people decide to do, and it should
                not have to be discovered by leaving a field blank. */}
            {lock.enabled && (
              <button
                type="button"
                className={styles.headerButton}
                onClick={() => setPasswordMode("remove")}
              >
                <LockOpen size={13} strokeWidth={2.25} />
                {t("Remove password")}
              </button>
            )}
          </div>
        )}
      </div>

      {passwordMode !== null && (
        <PasswordForm
          enabled={lock.enabled}
          mode={passwordMode}
          onDone={() => setPasswordMode(null)}
        />
      )}

      {/* Private folders, and the way to make one. Above everything else
          because it is the arrangement this page offers: without it, taking
          twenty things off the bar leaves twenty things in one list. */}
      <div className={styles.sectionBar}>
        <FolderLock size={15} strokeWidth={2.25} className={styles.sectionIcon} />
        <span className={styles.sectionTitle}>{t("Private folders")}</span>
        <span className={styles.sectionNote}>
          {t("Kept on this page only – not in the bookmarks manager, not on the bar. Anything filed into one is hidden by that act.")}
        </span>
        {newFolderName === null && (
          <button
            type="button"
            className={styles.headerButton}
            onClick={() => setNewFolderName("")}
          >
            <FolderPlus size={13} strokeWidth={2.25} />
            {t("New private folder")}
          </button>
        )}
      </div>

      {newFolderName !== null && (
        <form className={styles.folderForm} onSubmit={submitNewFolder}>
          <input
            className={styles.lockInput}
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
          <button type="submit" className={styles.lockSubmit} disabled={!newFolderName.trim()}>
            {t("Create")}
          </button>
          <button
            type="button"
            className={styles.headerButton}
            onClick={() => {
              setNewFolderName(null);
              setFolderError(null);
            }}
          >
            {t("Cancel")}
          </button>
        </form>
      )}

      {folderError && <div className={styles.folderError}>{folderError}</div>}

      {privateGroups.length === 0 && newFolderName === null && (
        <p className={styles.sectionEmpty}>
          {t("No private folders yet. Make one to sort what you have hidden – or to have somewhere to put things away into.")}
        </p>
      )}

      <div className={styles.list}>
        {privateGroups.map(({ folder, bookmarks: filed }) => {
          const expanded = expandedSites.has(folder.id);
          return (
            <div key={folder.id} className={styles.group}>
              <div className={styles.groupHeader}>
                <button
                  type="button"
                  className={styles.groupToggle}
                  aria-expanded={expanded}
                  onClick={() => toggleSite(folder.id)}
                >
                  <ChevronRight
                    size={14}
                    strokeWidth={2.25}
                    className={expanded ? `${styles.chevron} ${styles.chevronOpen}` : styles.chevron}
                  />
                  <FolderLock size={16} strokeWidth={2.25} />
                  <span className={styles.groupSite}>{folder.name}</span>
                  <span className={styles.groupCount}>{filed.length}</span>
                </button>
                <button
                  type="button"
                  className={styles.iconButton}
                  title={t("Rename “{0}”", { 0: folder.name })}
                  aria-label={t("Rename private folder {0}", { 0: folder.name })}
                  onClick={() => void renameFolder(folder)}
                >
                  <Pencil size={13} strokeWidth={2.25} />
                </button>
                {/* The way back out: the folder stops being private, moves to
                    the manager, and everything in it goes back on the bar.
                    Restoring one bookmark at a time also works — that takes
                    it out of the folder, since a bookmark on the bar cannot
                    live in a folder that exists to keep things off it. */}
                <button
                  type="button"
                  className={styles.restore}
                  title={t("Make “{0}” an ordinary folder", { 0: folder.name })}
                  aria-label={t("Make private folder {0} an ordinary folder", { 0: folder.name })}
                  onClick={async () => {
                    const count = filed.length;
                    const confirmed = await dialogs.confirm(
                      count === 0
                        ? t("Make “{name}” an ordinary folder? It moves to the bookmarks manager.", { name: folder.name })
                        : tn(count, "Make “{name}” an ordinary folder? It moves to the bookmarks manager, and its {n} bookmark goes back on the bookmarks bar.", "Make “{name}” an ordinary folder? It moves to the bookmarks manager, and its {n} bookmarks go back on the bookmarks bar.", { name: folder.name }),
                    );
                    if (confirmed) {
                      void setBookmarkFolderHidden(folder.id, false).catch((err) =>
                        setFolderError(
                          typeof err === "string" ? err : t("Couldn’t change that folder."),
                        ),
                      );
                    }
                  }}
                >
                  <LockOpen size={13} strokeWidth={2.25} />
                  {t("Unhide")}
                </button>
                {/* Deletes the folder, never its contents — they stay hidden,
                    just no longer filed. Said in the prompt, because "delete"
                    next to a list of bookmarks reads as deleting them. */}
                <button
                  type="button"
                  className={styles.remove}
                  title={t("Delete the folder “{0}”", { 0: folder.name })}
                  aria-label={t("Delete private folder {0}", { 0: folder.name })}
                  onClick={async () => {
                    const count = filed.length;
                    const confirmed = await dialogs.confirm(
                      count === 0
                        ? t("Delete the private folder “{name}”?", { name: folder.name })
                        : tn(count, "Delete the private folder “{name}”? The {n} bookmark in it stays hidden – it goes back to being grouped by site on this page.", "Delete the private folder “{name}”? The {n} bookmarks in it stay hidden – they go back to being grouped by site on this page.", { name: folder.name }),
                    );
                    if (confirmed) void deleteBookmarkFolder(folder.id);
                  }}
                >
                  <Trash2 size={13} strokeWidth={2.25} />
                </button>
              </div>
              {expanded && filed.length === 0 && (
                <p className={styles.groupEmpty}>
                  {t("Empty. Use the folder box on any hidden bookmark below to put it in here.")}
                </p>
              )}
              {expanded &&
                filed.map((bookmark) => (
                  <Row key={bookmark.id} bookmark={bookmark} folders={folders} nested />
                ))}
            </div>
          );
        })}
      </div>

      {hidden.length === 0 && (
        <div className={styles.empty}>
          <EyeOff size={22} strokeWidth={1.75} />
          {t("Nothing is hidden. Use the eye button on a bookmark to take it off the bar.")}
        </div>
      )}

      <div className={styles.list}>
        {folderGroups.map(({ folder, bookmarks: filed }) => {
          const expanded = expandedSites.has(folder.id);
          return (
            <div key={folder.id} className={styles.group}>
              <div className={styles.groupHeader}>
                <button
                  type="button"
                  className={styles.groupToggle}
                  aria-expanded={expanded}
                  onClick={() => toggleSite(folder.id)}
                >
                  <ChevronRight
                    size={14}
                    strokeWidth={2.25}
                    className={expanded ? `${styles.chevron} ${styles.chevronOpen}` : styles.chevron}
                  />
                  <Folder size={16} strokeWidth={2.25} />
                  <span className={styles.groupSite}>{folder.name}</span>
                  <span className={styles.groupCount}>{filed.length}</span>
                </button>
                <button
                  type="button"
                  className={styles.restore}
                  title={t("Show the {0} bookmarks on the bar again", { 0: folder.name })}
                  aria-label={t("Restore {0} bookmarks in {1}", { 0: filed.length, 1: folder.name })}
                  onClick={() => restore(filed)}
                >
                  <Undo2 size={13} strokeWidth={2.25} />
                  {t("Restore all")}
                </button>
                <button
                  type="button"
                  className={styles.remove}
                  title={t("Delete every bookmark in {0}", { 0: folder.name })}
                  aria-label={t("Delete {0} bookmarks in {1}", { 0: filed.length, 1: folder.name })}
                  onClick={async () => {
                    const count = filed.length;
                    const confirmed = await dialogs.confirm(
                      tn(count, "Delete {n} bookmark in “{name}”? This cannot be undone.", "Delete {n} bookmarks in “{name}”? This cannot be undone.", { name: folder.name }),
                    );
                    if (confirmed) void removeBookmarks(filed.map((b) => b.url));
                  }}
                >
                  <Trash2 size={13} strokeWidth={2.25} />
                </button>
              </div>
              {expanded &&
                filed.map((bookmark) => (
                  <Row key={bookmark.id} bookmark={bookmark} folders={folders} nested />
                ))}
            </div>
          );
        })}

        {groups.map((group) => {
          // A site with a single hidden bookmark is just a row — wrapping one
          // entry in a collapsible folder is pure ceremony.
          if (group.bookmarks.length === 1) {
            return (
              <Row key={group.bookmarks[0].id} bookmark={group.bookmarks[0]} folders={folders} />
            );
          }

          const expanded = expandedSites.has(group.site);
          return (
            <div key={group.site} className={styles.group}>
              <div className={styles.groupHeader}>
                <button
                  type="button"
                  className={styles.groupToggle}
                  aria-expanded={expanded}
                  onClick={() => toggleSite(group.site)}
                >
                  <ChevronRight
                    size={14}
                    strokeWidth={2.25}
                    className={expanded ? `${styles.chevron} ${styles.chevronOpen}` : styles.chevron}
                  />
                  <Favicon url={group.bookmarks[0].url} size={16} />
                  <span className={styles.groupSite}>{group.site}</span>
                  <span className={styles.groupCount}>{group.bookmarks.length}</span>
                </button>
                <FolderPicker
                  urls={group.bookmarks.map((b) => b.url)}
                  value={null}
                  folders={folders}
                  label={t("Folder for all {0} bookmarks", { 0: group.site })}
                />
                {/* Restoring the whole site in one go, because hiding it
                    happened in one go — the chip on the bar is what was
                    clicked, and this is that chip. */}
                <button
                  type="button"
                  className={styles.restore}
                  title={t("Show all {0} bookmarks on the bar again", { 0: group.site })}
                  aria-label={t("Restore all {0} bookmarks on {1}", { 0: group.bookmarks.length, 1: group.site })}
                  onClick={() => restore(group.bookmarks)}
                >
                  <Undo2 size={13} strokeWidth={2.25} />
                  {t("Restore all")}
                </button>
                {/* Asks first, unlike the per-row delete: this one throws
                    away several bookmarks at once, and the rows it would
                    take are collapsed out of sight while it is clicked. */}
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
                    if (confirmed) void removeBookmarks(group.bookmarks.map((b) => b.url));
                  }}
                >
                  <Trash2 size={13} strokeWidth={2.25} />
                </button>
              </div>
              {expanded &&
                group.bookmarks.map((bookmark) => (
                  <Row key={bookmark.id} bookmark={bookmark} folders={folders} nested />
                ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
