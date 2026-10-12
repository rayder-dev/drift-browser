import { emitTo } from "@tauri-apps/api/event";
import { PluginButtonView, PluginUi } from "../../lib/tauriApi";
import { windowLabel } from "../../lib/windowLabel";
import { useTabSystem } from "../../state/useTabSystem";
import { PluginButton } from "./PluginButtons";

// A plugin's button that is a tab of its own.
//
// Choosing it shows the plugin's page in the window and lights the button up as
// the tab that is open; no tab is added to the strip (the strip leaves that tab
// out, see `viewTabUrls`). Choosing it again goes back to the tab that was open
// before. The page is an ordinary plugin-page tab underneath -- the same sandboxed
// frame, the same address -- so nothing about what the plugin can do changes.

/** The address of the tab that shows `pluginId`'s page. */
export function viewUrl(pluginId: string): string {
  return `browser://plugin/${pluginId}`;
}

/** The addresses of tabs the strip leaves out because a button stands for
 * them: those of plugins that gave a button the `view` action. */
export function viewTabUrls(plugins: PluginUi[]): Set<string> {
  const urls = new Set<string>();
  for (const plugin of plugins) {
    if (plugin.extraButtons.some((button) => button.action === "view")) urls.add(viewUrl(plugin.pluginId));
  }
  return urls;
}

/** The tab that was open when the view was opened, so choosing the button
 * again can return to it. */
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
      // Back to where the person was; failing that, to the last tab the strip shows.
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
