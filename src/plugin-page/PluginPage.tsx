import { useTheme } from "../hooks/useTheme";
import { PluginFrame } from "./PluginFrame";

const OWN_ID = new URLSearchParams(window.location.search).get("id") ?? "";

export function PluginPage() {
  const { selection, customColors } = useTheme();
  return <PluginFrame pluginId={OWN_ID} themeKey={`${selection}|${JSON.stringify(customColors)}`} />;
}
