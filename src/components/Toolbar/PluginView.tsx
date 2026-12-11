import { emitTo } from "@ipc/event";
import { PluginButtonView, PluginUi } from "../../lib/ipcApi";
import { windowLabel } from "../../lib/windowLabel";
import { useTabSystem } from "../../state/useTabSystem";
import { PluginButton } from "./PluginButtons";

export function viewUrl(pluginId: string): string {
  return `browser://plugin/${pluginId}`;
}

export function viewTabUrls(plugins: PluginUi[]): Set<string> {
  const urls = new Set<string>();
  for (const plugin of plugins) {
    if (plugin.extraButtons.some((button) => button.action === "view")) urls.add(viewUrl(plugin.pluginId));
  }
  return urls;
}

let before: string | null = null;

interface PluginViewButtonProps {
  pluginId: string;
  button: PluginButtonView;
  className: string;
  showLabel?: boolean;
}

export function PluginViewButton({ pluginId, button, className, showLabel = false }: PluginViewButtonProps) {
  const { tabs, activeTabId, selectTab } = useTabSystem();
  const url = viewUrl(pluginId);
  const viewTab = tabs.find((tab) => tab.url === url);
  const active = viewTab !== undefined && viewTab.id === activeTabId;

  function toggle() {
    if (active) {
      const back =
        tabs.find((tab) => tab.id === before && tab.url !== url) ?? [...tabs].reverse().find((tab) => tab.url !== url);
      if (back) void selectTab(back.id);
      return;
    }
    before = activeTabId;
    if (viewTab) void selectTab(viewTab.id);
    else void emitTo(windowLabel(), "open-new-tab", { url });
  }

  return (
    <PluginButton
      pluginId={pluginId}
      button={button}
      className={className}
      active={active}
      onClick={toggle}
      showLabel={showLabel}
    />
  );
}
