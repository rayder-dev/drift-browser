import { HorizontalTabBar } from "./HorizontalTabBar";
import { useTabSystem } from "../../state/useTabSystem";

// Horizontal tabs live inside the titlebar row (see WindowControls.tsx);
// vertical tabs live in their own reserved strip down the content area
// instead (VerticalTabList, rendered by App.tsx, positioned to match
// layout_metrics's sidebar_inset in src-tauri/src/state/browser_state.rs) —
// so in vertical mode this renders nothing here.
export function TabBar() {
  const { settings } = useTabSystem();
  if (settings.tabLayout === "vertical") return null;
  return <HorizontalTabBar />;
}
