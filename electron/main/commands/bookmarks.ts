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

export function registerBookmarkCommands(engine: BrowserEngine, { bookmarks, folders, lock }: BookmarkServices): void {
  const everywhere = ["chrome", "overlay", "internal"] as const;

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

  engine.commands.register("reset_hidden_bookmarks", {
    allow: everywhere,
    validate: noArgs,
    handler: () => {
      const privateIds = new Set(folders.hiddenIds());
      bookmarks.removeIf((b) => b.hidden || (b.folderId !== null && privateIds.has(b.folderId)));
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
      if (a.hidden && !lock.isOpen()) throw new Error("Unlock the hidden bookmarks first.");
      const folder = folders.create(a.name, a.hidden);
      notifyFolders();
      return folder;
    },
  });

  engine.commands.register("set_bookmark_folder_hidden", {
    allow: everywhere,
    validate: (raw) => ({ id: str(record(raw).id, 64), hidden: bool(record(raw).hidden) }),
    handler: (a) => {
      if (!a.hidden && !lock.isOpen()) throw new Error("Unlock the hidden bookmarks first.");
      folders.setHidden(a.id, a.hidden);
      bookmarks.setHiddenIf((b) => b.folderId === a.id, a.hidden);
      notifyFolders();
      broadcastBookmarks();
    },
  });

  engine.commands.register("rename_bookmark_folder", {
    allow: everywhere,
    validate: (raw) => ({ id: str(record(raw).id, 64), name: str(record(raw).name, 200) }),
    handler: (a) => {
      if (!lock.isOpen() && folders.isHidden(a.id)) throw new Error("Unlock the hidden bookmarks first.");
      folders.rename(a.id, a.name);
      notifyFolders();
    },
  });

  engine.commands.register("delete_bookmark_folder", {
    allow: everywhere,
    validate: (raw) => ({ id: str(record(raw).id, 64) }),
    handler: (a) => {
      if (!lock.isOpen() && folders.isHidden(a.id)) throw new Error("Unlock the hidden bookmarks first.");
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
      if (!lock.isOpen() && a.folderId !== null && folders.isHidden(a.folderId)) throw new Error("Unlock the hidden bookmarks first.");
      bookmarks.setFolder(a.urls, a.folderId, lock.isOpen());
      const target = a.folderId;
      if (target !== null && folders.isHidden(target)) bookmarks.setHiddenIf((b) => b.folderId === target, true);
      return broadcastBookmarks();
    },
  });

  engine.commands.register("add_bookmark", {
    allow: everywhere,
    validate: (raw) => ({ url: str(record(raw).url), title: str(record(raw).title, 2000) }),
    handler: (a) => {
      bookmarks.add(a.url, a.title, lock.isOpen());
      return broadcastBookmarks();
    },
  });

  engine.commands.register("rename_bookmark", {
    allow: everywhere,
    validate: (raw) => ({ url: str(record(raw).url), title: str(record(raw).title, 2000) }),
    handler: (a) => {
      bookmarks.renameByUrl(a.url, a.title, lock.isOpen());
      return broadcastBookmarks();
    },
  });

  engine.commands.register("set_bookmarks_hidden", {
    allow: everywhere,
    validate: (raw) => ({ urls: strList(record(raw).urls), hidden: bool(record(raw).hidden) }),
    handler: (a) => {
      if (!a.hidden && !lock.isOpen()) throw new Error("Unlock the hidden bookmarks first.");
      bookmarks.setHidden(a.urls, a.hidden);
      if (!a.hidden) {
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
      bookmarks.removeByUrls(a.urls, lock.isOpen());
      return broadcastBookmarks();
    },
  });

  engine.commands.register("remove_bookmark", {
    allow: everywhere,
    validate: (raw) => ({ url: str(record(raw).url) }),
    handler: (a) => {
      bookmarks.removeByUrls([a.url], lock.isOpen());
      return broadcastBookmarks();
    },
  });
}
