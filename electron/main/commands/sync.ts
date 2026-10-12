import type { BrowserEngine } from "../engine/BrowserEngine";
import { noArgs } from "../ipc/validate";
import { pickFolder } from "../lib/dialogs";
import type { SettingsStore } from "../settings/settings";
import { runSync, type SyncDeps, type SyncState } from "../sync";

const UI = ["chrome", "overlay", "internal"] as const;

/** The settings panel's view of sync. Port of commands/sync.rs. */
export function registerSyncCommands(engine: BrowserEngine, state: SyncState, deps: SyncDeps, settings: SettingsStore): void {
  engine.commands.register("get_sync_status", { allow: UI, validate: noArgs, handler: () => ({ deviceId: state.deviceId, lastSyncAt: state.lastSyncAt }) });
  engine.commands.register("sync_now", { allow: UI, validate: noArgs, handler: () => runSync(state, deps) });
  // The folder is chosen here and stored here: one round trip, and no moment in which the dialog has been answered but the setting has not.
  engine.commands.register("pick_sync_folder", {
    allow: UI,
    validate: noArgs,
    handler: async () => {
      const folder = await pickFolder();
      if (!folder) return null;
      engine.broadcast("settings-changed", settings.update({ syncFolder: folder }));
      return folder;
    },
  });
}
