import { BaseWindow, dialog, shell } from "electron";
import type { DownloadManager } from "../downloads/manager";
import { discardPartialFiles, riskOf } from "../downloads/safety";
import type { DownloadEntry, DownloadsStore } from "../downloads/storage";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { noArgs, record, str } from "../ipc/validate";
import type { SettingsStore } from "../settings/settings";

export function registerDownloadCommands(
  engine: BrowserEngine,
  store: DownloadsStore,
  manager: DownloadManager,
  settings: SettingsStore,
): void {
  const everywhere = ["chrome", "overlay", "internal"] as const;
  const id64 = (raw: unknown) => ({ id: str(record(raw).id, 64) });
  const changed = () => engine.broadcast("downloads-changed", null);

  const discardPartials = (entries: DownloadEntry[]) => discardPartialFiles(entries);

  const forgetPrivate = () => {
    if (engine.windows.all().some((w) => w.privateKey !== null)) return;
    const gone = store.removeWhere((e) => e.incognito && e.state !== "inProgress");
    if (gone.length === 0) return;
    for (const e of gone) manager.forget(e.id);
    discardPartials(gone);
    changed();
  };
  engine.windows.onClosed(forgetPrivate);

  engine.commands.register("get_downloads", {
    allow: everywhere,
    validate: noArgs,
    handler: () => {
      const warn = settings.get().warnRiskyDownloads;
      return store.list().map((entry) => ({ ...entry, risk: warn ? riskOf(entry.filename, entry.url) : null }));
    },
  });

  engine.commands.register("clear_downloads", {
    allow: everywhere,
    validate: noArgs,
    handler: () => {
      const removed = store.clear();
      discardPartials(removed);
      for (const e of removed) manager.forget(e.id);
      changed();
    },
  });

  engine.commands.register("remove_download", {
    allow: everywhere,
    validate: id64,
    handler: (a) => {
      const removed = store.remove(a.id);
      if (removed) {
        manager.forget(removed.id);
        discardPartials([removed]);
      }
      changed();
    },
  });

  engine.commands.register("cancel_download", { allow: everywhere, validate: id64, handler: (a) => manager.cancel(a.id) });
  engine.commands.register("pause_download", { allow: everywhere, validate: id64, handler: (a) => manager.pause(a.id) });
  engine.commands.register("resume_download", { allow: everywhere, validate: id64, handler: (a) => manager.resume(a.id) });

  engine.commands.register("pick_download_dir", {
    allow: everywhere,
    validate: noArgs,
    handler: async () => {
      const parent = BaseWindow.getFocusedWindow() ?? undefined;
      const options = { properties: ["openDirectory" as const, "createDirectory" as const] };
      const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
      const folder = result.canceled ? undefined : result.filePaths[0];
      if (!folder) return null;
      engine.broadcast("settings-changed", settings.update({ downloadDir: folder }));
      return folder;
    },
  });

  engine.commands.register("show_download_in_folder", {
    allow: everywhere,
    validate: (raw) => ({ path: str(record(raw).path, 4096) }),
    handler: (a) => {
      if (!store.list().some((e) => e.path === a.path)) {
        console.warn(`refusing to reveal a path that is not a recorded download: ${a.path}`);
        throw new Error("unknown download");
      }
      shell.showItemInFolder(a.path);
    },
  });

  engine.commands.register("open_download", {
    allow: everywhere,
    validate: (raw) => ({ path: str(record(raw).path, 4096) }),
    handler: async (a) => {
      if (!store.list().some((e) => e.path === a.path && e.state === "completed")) {
        console.warn(`refusing to open a path that is not a finished download: ${a.path}`);
        throw new Error("unknown download");
      }
      const err = await shell.openPath(a.path);
      if (err) throw new Error(err);
    },
  });
}
