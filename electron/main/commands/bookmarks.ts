import type { Bookmark, BookmarksStore } from "../bookmarks/storage";
import type { Folder, FoldersStore } from "../bookmarks/folders";
import type { HiddenLock } from "../bookmarks/lock";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { bool, noArgs, optStr, record, str, strList } from "../ipc/validate";

export interface BookmarkServices {
  bookmarks: BookmarksStore;
  folders: FoldersStore;
  lock: HiddenLock;
}

/** Port of the bookmark commands in src-tauri/src/commands/bookmarks.rs (import, export, link check follow). */
export function registerBookmarkCommands(engine: BrowserEngine, { bookmarks, folders, lock }: BookmarkServices): void {
  const everywhere = ["chrome", "overlay", "internal"] as const;

  // Hidden bookmarks and private folders are only shown while the lock is open.
  const visibleBookmarks = (): Bookmark[] => (lock.isOpen() ? bookmarks.list() : bookmarks.list().filter((b) => !b.hidden));
  const visibleFolders = (): Folder[] => (lock.isOpen() ? folders.list() : folders.list().filter((f) => !f.hidden));
  const lockStatus = () => ({ enabled: lock.isSet(), unlocked: lock.isOpen() });

  const broadcastBookmarks = (): Bookmark[] => {
    const visible = visibleBookmarks();
    engine.broadcast("bookmarks-changed", visible);
    return visible;
  };
  const notifyFolders = () => engine.broadcast("bookmark-folders-changed", visibleFolders());
  const notifyLock = () => engine.broadcast("hidden-lock-changed", lockStatus());
  const everythingChanged = () => {
    engine.broadcast("bookmarks-changed", visibleBookmarks());
    notifyFolders();
    notifyLock();
  };

  engine.commands.register("get_bookmarks", { allow: everywhere, validate: noArgs, handler: visibleBookmarks });
  engine.commands.register("get_bookmark_folders", { allow: everywhere, validate: noArgs, handler: visibleFolders });
  engine.commands.register("get_hidden_lock_status", { allow: everywhere, validate: noArgs, handler: lockStatus });

  engine.commands.register("unlock_hidden_bookmarks", {
    allow: everywhere,
    validate: (raw) => ({ password: str(record(raw).password, 1024) }),
    handler: async (a) => {
      const ok = await lock.unlock(a.password);
      if (ok) everythingChanged();
      return ok;
    },
  });

  engine.commands.register("lock_hidden_bookmarks", {
    allow: everywhere,
    validate: noArgs,
    handler: () => {
      lock.lock();
      everythingChanged();
    },
  });

  // "Forgot the password": the hidden items go with it, then the lock is dropped.
  engine.commands.register("reset_hidden_bookmarks", {
    allow: everywhere,
    validate: noArgs,
    handler: () => {
      const privateIds = new Set(folders.hiddenIds());
      const doomed = bookmarks
        .list()
        .filter((b) => b.hidden || (b.folderId !== null && privateIds.has(b.folderId)))
        .map((b) => b.url);
      if (doomed.length > 0) bookmarks.removeByUrls(doomed);
      for (const id of privateIds) folders.remove(id);
      lock.forget();
      everythingChanged();
    },
  });

  engine.commands.register("set_hidden_lock_password", {
    allow: everywhere,
    validate: (raw) => {
      const r = record(raw);
      return { current: optStr(r.current, 1024), next: optStr(r.next, 1024) };
    },
    handler: async (a) => {
      await lock.setPassword(a.current, a.next);
      notifyLock();
    },
  });

  engine.commands.register("create_bookmark_folder", {
    allow: everywhere,
    validate: (raw) => ({ name: str(record(raw).name, 200), hidden: bool(record(raw).hidden) }),
    handler: (a) => {
      const folder = folders.create(a.name, a.hidden);
      notifyFolders();
      return folder;
    },
  });

  engine.commands.register("set_bookmark_folder_hidden", {
    allow: everywhere,
    validate: (raw) => ({ id: str(record(raw).id, 64), hidden: bool(record(raw).hidden) }),
    handler: (a) => {
      folders.setHidden(a.id, a.hidden);
      // What is in the folder follows it in or out of the lock.
      const urls = bookmarks.list().filter((b) => b.folderId === a.id).map((b) => b.url);
      if (urls.length > 0) bookmarks.setHidden(urls, a.hidden);
      notifyFolders();
      broadcastBookmarks();
    },
  });

  engine.commands.register("rename_bookmark_folder", {
    allow: everywhere,
    validate: (raw) => ({ id: str(record(raw).id, 64), name: str(record(raw).name, 200) }),
    handler: (a) => {
      folders.rename(a.id, a.name);
      notifyFolders();
    },
  });

  engine.commands.register("delete_bookmark_folder", {
    allow: everywhere,
    validate: (raw) => ({ id: str(record(raw).id, 64) }),
    handler: (a) => {
      bookmarks.clearFolder(a.id);
      folders.remove(a.id);
      notifyFolders();
      broadcastBookmarks();
    },
  });

  engine.commands.register("set_bookmark_folder", {
    allow: everywhere,
    validate: (raw) => ({ urls: strList(record(raw).urls), folderId: optStr(record(raw).folderId, 64) ?? null }),
    handler: (a) => {
      bookmarks.setFolder(a.urls, a.folderId);
      // Filing something into a private folder makes it private.
      if (a.folderId !== null && folders.isHidden(a.folderId)) bookmarks.setHidden(a.urls, true);
      return broadcastBookmarks();
    },
  });

  engine.commands.register("add_bookmark", {
    allow: everywhere,
    validate: (raw) => ({ url: str(record(raw).url), title: str(record(raw).title, 2000) }),
    handler: (a) => {
      bookmarks.add(a.url, a.title);
      return broadcastBookmarks();
    },
  });

  engine.commands.register("rename_bookmark", {
    allow: everywhere,
    validate: (raw) => ({ url: str(record(raw).url), title: str(record(raw).title, 2000) }),
    handler: (a) => {
      bookmarks.renameByUrl(a.url, a.title);
      return broadcastBookmarks();
    },
  });

  engine.commands.register("set_bookmarks_hidden", {
    allow: everywhere,
    validate: (raw) => ({ urls: strList(record(raw).urls), hidden: bool(record(raw).hidden) }),
    handler: (a) => {
      bookmarks.setHidden(a.urls, a.hidden);
      if (!a.hidden) {
        // A bookmark that is no longer private cannot stay in a private folder.
        const privateIds = new Set(folders.hiddenIds());
        const unfile = bookmarks
          .list()
          .filter((b) => !b.hidden && b.folderId !== null && privateIds.has(b.folderId))
          .map((b) => b.url);
        if (unfile.length > 0) bookmarks.setFolder(unfile, null);
      }
      return broadcastBookmarks();
    },
  });

  engine.commands.register("remove_bookmarks", {
    allow: everywhere,
    validate: (raw) => ({ urls: strList(record(raw).urls) }),
    handler: (a) => {
      bookmarks.removeByUrls(a.urls);
      return broadcastBookmarks();
    },
  });

  engine.commands.register("remove_bookmark", {
    allow: everywhere,
    validate: (raw) => ({ url: str(record(raw).url) }),
    handler: (a) => {
      bookmarks.removeByUrl(a.url);
      return broadcastBookmarks();
    },
  });
}
