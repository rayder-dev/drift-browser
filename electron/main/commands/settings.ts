import type { BrowserEngine } from "../engine/BrowserEngine";
import { noArgs, record } from "../ipc/validate";
import type { SettingsStore } from "../settings/settings";

/** get_settings, update_settings, get_ui_language: what every page reads at startup. */
export function registerSettingsCommands(engine: BrowserEngine, settings: SettingsStore): void {
  const everywhere = ["chrome", "overlay", "internal"] as const;

  engine.commands.register("get_settings", {
    allow: everywhere,
    validate: noArgs,
    handler: () => settings.get(),
  });

  engine.commands.register("update_settings", {
    allow: everywhere,
    validate: (raw) => ({ patch: record(record(raw).patch) }),
    handler: (a) => {
      const updated = settings.update(a.patch);
      // Tab layout, sidebar width, the bookmarks bar and compact mode move where the page sits.
      engine.relayout();
      // Every open page learns of the change, as the old backend did.
      engine.broadcast("settings-changed", updated);
      return updated;
    },
  });

  engine.commands.register("get_ui_language", {
    allow: everywhere,
    validate: noArgs,
    handler: () => settings.resolvedUiLanguage(),
  });
}
