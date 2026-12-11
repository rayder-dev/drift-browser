import { app, type WebContents } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { canonicalUrl, type BookmarksStore } from "../bookmarks/storage";
import type { FoldersStore } from "../bookmarks/folders";
import type { HiddenLock } from "../bookmarks/lock";
import type { DownloadManager } from "../downloads/manager";
import { discardPartialFiles } from "../downloads/safety";
import type { DownloadsStore } from "../downloads/storage";
import type { BrowserEngine } from "../engine/BrowserEngine";
import type { HistoryStore } from "../history/storage";
import { bool, noArgs, record, str } from "../ipc/validate";
import { downloadLatest, listAvailable } from "../plugins/catalog";
import { PluginHost, type PluginServices } from "../plugins/host";
import { isCompatibleWith, isOlderVersion, isValidId, parseManifest, requiresNewerBrowser } from "../plugins/manifest";
import { PLUGIN_SCHEME_PRIVILEGES, registerPluginProtocol } from "../plugins/pageProtocol";
import { PluginsStore, type InstalledPlugin } from "../plugins/store";
import { PluginUiState, TOOLBAR_COMMAND, declaresCommand } from "../plugins/ui";
import type { PageIndexStore } from "../pageIndex/storage";
import { readJson } from "../storage/atomicFile";
import type { SettingsStore } from "../settings/settings";

export { PLUGIN_SCHEME_PRIVILEGES };

const CHROME = ["chrome"] as const;
const INTERNAL = ["internal"] as const;
const CHROME_OR_PAGE = ["chrome", "internal"] as const;

export interface PluginDeps {
  profileDir: string;
  backgroundPreload: string;
  settings: SettingsStore;
  bookmarks: BookmarksStore;
  folders: FoldersStore;
  lock: HiddenLock;
  history: HistoryStore;
  pageIndex: PageIndexStore;
  downloads: DownloadsStore;
  downloadManager: DownloadManager;
}

export function pluginIdFromPageUrl(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "drift-app:" || u.hostname !== "app" || u.pathname !== "/plugin-page.html") return null;
  const id = u.searchParams.get("id") ?? "";
  return isValidId(id) ? id : null;
}

export function installFromDir(store: PluginsStore, dir: string, appVersion: string): InstalledPlugin {
  let raw: string;
  try {
    raw = fs.readFileSync(path.join(dir, "plugin.json"), "utf8");
  } catch (e) {
    throw new Error(`couldn't read plugin.json: ${(e as Error).message}`);
  }
  const min = requiresNewerBrowser(raw, appVersion);
  if (min) throw new Error(`this extension needs Drift ${min} or newer (this build is ${appVersion})`);
  const manifest = parseManifest(raw);
  if (!isCompatibleWith(manifest, appVersion)) {
    throw new Error(`plugin requires browser version >= ${manifest.minBrowserVersion} (this build is ${appVersion})`);
  }
  return store.install(manifest, dir);
}

export function refuseDowngrade(store: PluginsStore, dir: string): void {
  const manifest = parseManifest(fs.readFileSync(path.join(dir, "plugin.json"), "utf8"));
  const installed = store.get(manifest.id);
  if (installed && isOlderVersion(manifest.version, installed.manifest.version)) {
    throw new Error(
      `the catalogue offers version ${manifest.version} but ${installed.manifest.version} is already installed; an older release is not installed over a newer one`,
    );
  }
}

export function registerPluginCommands(engine: BrowserEngine, deps: PluginDeps): PluginHost {
  const store = new PluginsStore(deps.profileDir);
  const ui = new PluginUiState();
  engine.sessions.onSessionCreated((ses) => registerPluginProtocol(ses, store));

  const visibleBookmarks = () => (deps.lock.isOpen() ? deps.bookmarks.list() : deps.bookmarks.list().filter((b) => !b.hidden));
  const broadcastBookmarks = () => engine.broadcast("bookmarks-changed", visibleBookmarks());
  const openBookmarks = () => deps.bookmarks.list().filter((b) => !b.hidden);
  const isHiddenUrl = (url: string) => {
    const key = canonicalUrl(url);
    return deps.bookmarks.list().some((b) => b.hidden && canonicalUrl(b.url) === key);
  };
  const isOpenBookmark = (url: string) => {
    const key = canonicalUrl(url);
    return openBookmarks().some((b) => canonicalUrl(b.url) === key);
  };

  const services: PluginServices = {
    bookmarks: () => openBookmarks().map((b) => ({ id: b.id, url: b.url, title: b.title, createdAt: b.createdAt, folderId: b.folderId })),
    bookmarkFolders: () => deps.folders.list().filter((f) => !f.hidden).map((f) => ({ id: f.id, name: f.name, createdAt: f.createdAt })),
    bookmarkAdd: (url, title) => {
      if (isHiddenUrl(url)) return;
      deps.bookmarks.add(url, title);
      broadcastBookmarks();
    },
    bookmarkRemove: (url) => {
      if (!isOpenBookmark(url)) return false;
      deps.bookmarks.removeByUrls([url], false);
      broadcastBookmarks();
      return true;
    },
    bookmarkRename: (url, title) => {
      if (!isOpenBookmark(url)) return false;
      deps.bookmarks.renameByUrl(url, title, false);
      broadcastBookmarks();
      return true;
    },
    historySearch: (query, limit) => deps.history.recent(query, limit),
    historyRemove: (url) => {
      const removed = deps.history.removeUrl(url) > 0;
      if (removed) {
        deps.pageIndex.removeUrl(url);
        engine.broadcast("history-changed", null);
      }
      return removed;
    },
    downloads: () =>
      deps.downloads.list().filter((d) => !d.incognito).map((d) => ({
        id: d.id,
        url: d.url,
        filename: d.filename,
        state: d.state,
        startedAt: d.startedAt,
        receivedBytes: d.receivedBytes,
        totalBytes: d.totalBytes,
      })),
    downloadExists: (id) => deps.downloads.get(id)?.incognito === false,
    downloadControl: (id, action) => {
      if (deps.downloads.get(id)?.incognito !== false) return;
      if (action === "pause") deps.downloadManager.pause(id);
      else if (action === "resume") deps.downloadManager.resume(id);
      else if (action === "cancel") deps.downloadManager.cancel(id);
      else {
        const removed = deps.downloads.remove(id);
        if (removed) {
          deps.downloadManager.forget(removed.id);
          discardPartialFiles([removed]);
        }
        engine.broadcast("downloads-changed", null);
      }
    },
    legacyStashes: () => {
      const stored = readJson<{ createdAt?: number }[]>(path.join(deps.profileDir, "tab_stashes.json"));
      const stashes = Array.isArray(stored) ? [...stored].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)) : [];
      return { stashes, showButtons: deps.settings.get().showStashButtons };
    },
  };

  const host = new PluginHost(engine, store, ui, services, deps.backgroundPreload);
  const changed = () => engine.broadcast("plugin-ui-changed", null);

  const closeBackground = (id: string) => {
    host.close(id);
    ui.forget(id);
  };

  engine.commands.register("list_plugins", { allow: INTERNAL, validate: noArgs, handler: () => store.list() });

  engine.commands.register("list_available_plugins", {
    allow: INTERNAL,
    validate: (raw) => ({ refresh: bool(record(raw).refresh) }),
    handler: (a) => listAvailable(a.refresh, app.getVersion()),
  });

  engine.commands.register("install_available_plugin", {
    allow: INTERNAL,
    validate: (raw) => ({ repo: str(record(raw).repo, 100) }),
    handler: async (a) => {
      const staging = fs.mkdtempSync(path.join(os.tmpdir(), "drift-plugin-"));
      try {
        await downloadLatest(a.repo, staging);
        refuseDowngrade(store, staging);
        const manifest = parseManifest(fs.readFileSync(path.join(staging, "plugin.json"), "utf8"));
        const wasRunning = store.list().some((p) => p.manifest.id === manifest.id && p.enabled);
        closeBackground(manifest.id);
        let installed;
        try {
          installed = installFromDir(store, staging, app.getVersion());
        } catch (e) {
          if (wasRunning) {
            try {
              host.spawn(manifest.id);
            } catch {
              void 0;
            }
          }
          throw e;
        }
        changed();
        return installed;
      } finally {
        fs.rmSync(staging, { recursive: true, force: true });
      }
    },
  });

  engine.commands.register("set_plugin_enabled", {
    allow: INTERNAL,
    validate: (raw) => ({ id: str(record(raw).id, 64), enabled: bool(record(raw).enabled) }),
    handler: (a) => {
      const plugin = store.setEnabled(a.id, a.enabled);
      if (!plugin) throw new Error(`no installed plugin with id "${a.id}"`);
      if (a.enabled) {
        try {
          host.spawn(a.id);
        } catch (e) {
          store.setEnabled(a.id, false);
          changed();
          throw e;
        }
      } else {
        closeBackground(a.id);
      }
      changed();
      return plugin;
    },
  });

  engine.commands.register("uninstall_plugin", {
    allow: INTERNAL,
    validate: (raw) => ({ id: str(record(raw).id, 64) }),
    handler: (a) => {
      closeBackground(a.id);
      store.uninstall(a.id);
      changed();
    },
  });

  engine.commands.register("list_plugin_ui", { allow: CHROME, validate: noArgs, handler: () => ui.contributions(store.list()) });

  engine.commands.register("run_plugin_command", {
    allow: CHROME,
    validate: (raw) => {
      const r = record(raw);
      return { pluginId: str(r.pluginId, 64), commandId: str(r.commandId, 64), text: r.text == null ? "" : str(r.text, 10_000) };
    },
    handler: (a, ctx) => {
      const plugin = store.get(a.pluginId);
      if (!plugin?.enabled || !plugin.grantedPermissions.includes("ui")) throw new Error("plugin not installed or not enabled");
      const known = declaresCommand(plugin, a.commandId) || (a.commandId !== TOOLBAR_COMMAND && ui.hasPaletteItem(a.pluginId, a.commandId));
      if (!known) throw new Error(`plugin has no command "${a.commandId}"`);
      return host.runCommand(a.pluginId, engine.labelOf(ctx.sender), a.commandId, a.text);
    },
  });

  engine.commands.register("plugin_frontend_reply", {
    allow: CHROME,
    validate: (raw) => ({ requestId: str(record(raw).requestId, 64), response: record(raw).response ?? null }),
    handler: (a) => {
      if (!host.pending.resolve("@chrome", a.requestId, a.response)) console.debug("window answered an unknown request");
    },
  });

  engine.commands.register("plugin_open_popup", {
    allow: CHROME,
    validate: (raw) => ({ pluginId: str(record(raw).pluginId, 64) }),
    handler: (a, ctx) => {
      if (!isValidId(a.pluginId)) throw new Error("invalid plugin id");
      const plugin = store.get(a.pluginId);
      if (!store.hasPermission(a.pluginId, "ui")) throw new Error("permission not granted: ui");
      if (!plugin?.manifest.ui?.page) throw new Error("this plugin declares no ui.page");
      ui.openPopup(engine.labelOf(ctx.sender), a.pluginId);
    },
  });

  engine.commands.register("plugin_close_popup", { allow: CHROME, validate: noArgs, handler: (_a, ctx) => ui.closePopup(engine.labelOf(ctx.sender)) });

  const pagePlugin = (ctx: { sender: WebContents; kind: string }): InstalledPlugin => {
    let id: string | null | undefined;
    if (ctx.kind === "chrome") id = ui.popupPlugin(engine.labelOf(ctx.sender));
    else id = pluginIdFromPageUrl(ctx.sender.getURL());
    if (!id) throw new Error(ctx.kind === "chrome" ? "no extension panel is open in this window" : "not called from a plugin page");
    if (!store.hasPermission(id, "ui")) throw new Error("permission not granted: ui");
    const plugin = store.get(id);
    if (!plugin) throw new Error("plugin not installed");
    return plugin;
  };

  engine.commands.register("plugin_page_info", {
    allow: CHROME_OR_PAGE,
    validate: noArgs,
    handler: (_a, ctx) => {
      const plugin = pagePlugin(ctx);
      const page = plugin.manifest.ui?.page;
      if (!page) throw new Error("this plugin declares no ui.page");
      return { id: plugin.manifest.id, name: plugin.manifest.name, names: plugin.manifest.names, page, icon: plugin.manifest.icon ?? null };
    },
  });

  engine.commands.register("plugin_page_storage_get", {
    allow: CHROME_OR_PAGE,
    validate: (raw) => ({ key: str(record(raw).key, 1000) }),
    handler: (a, ctx) => {
      const id = pagePlugin(ctx).manifest.id;
      if (!store.hasPermission(id, "storage")) throw new Error("permission not granted: storage");
      return store.storageGet(id, a.key);
    },
  });

  engine.commands.register("plugin_page_send", {
    allow: CHROME_OR_PAGE,
    validate: (raw) => ({ message: record(raw).message ?? null }),
    handler: (a, ctx) => host.sendFromPage(pagePlugin(ctx).manifest.id, a.message),
  });

  return host;
}
