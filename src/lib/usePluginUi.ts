import { useEffect, useState } from "react";
import { listen } from "./events";
import { PluginUi, listPluginUi } from "./tauriApi";
import { getUiLanguage } from "../i18n";

/** A plugin's title in the interface language, falling back to its own. */
export function localizedTitle(title: string, titles: Record<string, string>): string {
  return titles[getUiLanguage()] ?? title;
}

/**
 * What enabled plugins add to this window's interface: toolbar buttons and
 * command palette entries. Follows `plugin-ui-changed`, which Rust sends when
 * a plugin is enabled, disabled or removed, or changes its own button.
 */
export function usePluginUi(): PluginUi[] {
  const [ui, setUi] = useState<PluginUi[]>([]);

  useEffect(() => {
    const load = () => {
      void listPluginUi()
        .then(setUi)
        .catch(() => setUi([]));
    };
    load();
    const unlisten = listen("plugin-ui-changed", load);
    return () => {
      void unlisten.then((off) => off());
    };
  }, []);

  return ui;
}
