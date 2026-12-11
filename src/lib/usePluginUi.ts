import { useEffect, useState } from "react";
import { listen } from "./events";
import { PluginUi, listPluginUi } from "./ipcApi";
import { getUiLanguage } from "../i18n";

export function localizedTitle(title: string, titles: Record<string, string>): string {
  return titles[getUiLanguage()] ?? title;
}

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
