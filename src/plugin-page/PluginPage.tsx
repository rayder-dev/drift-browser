import { useTheme } from "../hooks/useTheme";
import { PluginFrame } from "./PluginFrame";

// The page of one plugin, in a tab. Which plugin this is comes from this tab's
// own address (`?id=`) and is confirmed by Rust, which reads the same address
// -- never from the frame. The framing itself is in PluginFrame.
const OWN_ID = new URLSearchParams(window.location.search).get("id") ?? "";

export function PluginPage() {
  const { selection, customColors } = useTheme();
  return <PluginFrame pluginId={OWN_ID} themeKey={`${selection}|${JSON.stringify(customColors)}`} />;
}
