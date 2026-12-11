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
} from "../lib/ipcApi";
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

function LockScreen() {
  const [password, setPassword] = useState("");
  const [wrong, setWrong] = useState(false);
  const [resetting, setResetting] = useState(false);

  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    try {
      const ok = await unlockHiddenBookmarks(password);
      setWrong(!ok);
    } catch {
      setWrong(true);
    } finally {
      setPassword("");
      setBusy(false);
    }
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
        <p className={styles.lockNote}>
          {t("Keeps these bookmarks off the browser’s own pages. It doesn’t encrypt them – anyone with access to this computer’s files can still read them. There is no way to recover a forgotten password.")}
        </p>
      )}
    </form>
  );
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
  const Row = (isBookmarklet(bookmark.url) ? "div" : "a") as "a";
  return (
    <Row
      className={nested ? `${styles.row} ${styles.rowNested}` : styles.row}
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
    </Row>
  );
}

export function HiddenPage() {
  useTheme();
  const dialogs = useDialogs();
  useBookmarkRename(dialogs.prompt);

  const hidden = useBookmarks().filter((b) => b.hidden);

  const [folders, setFolders] = useState<BookmarkFolder[]>([]);
  useEffect(() => {
    void getBookmarkFolders().then(setFolders).catch(() => undefined);
    const unlisten = listen<BookmarkFolder[]>("bookmark-folders-changed", (e) =>
      setFolders(e.payload),
    );
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  const privateGroups = folders
    .filter((folder) => folder.hidden)
    .map((folder) => ({ folder, bookmarks: hidden.filter((b) => b.folderId === folder.id) }));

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
    void getHiddenLockStatus()
      .then(async (status) => {
        if (status.enabled && status.unlocked) {
          await lockHiddenBookmarks();
          setLock({ ...status, unlocked: false });
          return;
        }
        setLock(status);
      })
      .catch(() => setLock({ enabled: true, unlocked: false }));
    const unlisten = listen<HiddenLockStatus>("hidden-lock-changed", (e) => setLock(e.payload));
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  const [passwordMode, setPasswordMode] = useState<"change" | "remove" | null>(null);

  const [expandedSites, setExpandedSites] = useState<Set<string>>(new Set());

  const [newFolderName, setNewFolderName] = useState<string | null>(null);
  const [folderError, setFolderError] = useState<string | null>(null);

  async function submitNewFolder(e: FormEvent) {
    e.preventDefault();
    const name = (newFolderName ?? "").trim();
    if (!name) return;
    try {
      const folder = await createBookmarkFolder(name, true);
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
