import { BaseWindow, dialog, shell } from "electron";
import fs from "node:fs";
import type { DownloadManager } from "../downloads/manager";
import { riskOf } from "../downloads/safety";
import type { DownloadEntry, DownloadState, DownloadsStore } from "../downloads/storage";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { noArgs, record, str } from "../ipc/validate";
import type { SettingsStore } from "../settings/settings";

/** Port of the direct-download commands in src-tauri/src/commands/downloads.rs (stream and page downloads follow). */
export function registerDownloadCommands(
  engine: BrowserEngine,
  store: DownloadsStore,
  manager: DownloadManager,
  settings: SettingsStore,
): void {
  const everywhere = ["chrome", "overlay", "internal"] as const;
  const id64 = (raw: unknown) => ({ id: str(record(raw).id, 64) });
  const changed = () => engine.broadcast("downloads-changed", null);

  /** What a stopped download leaves behind that nobody can resume once its record is gone. */
  const discardPartials = (entries: DownloadEntry[]) => {
    const stopped: DownloadState[] = ["paused", "interrupted", "failed"];
    for (const e of entries.filter((x) => stopped.includes(x.state))) {
      for (const p of [e.path, `${e.path}.crdownload`]) fs.rmSync(p, { force: true });
    }
  };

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

  // Only a file the browser itself downloaded can be revealed; a page cannot use this to probe the disk.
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
}
