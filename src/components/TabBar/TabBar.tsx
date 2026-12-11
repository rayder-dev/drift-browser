import { HorizontalTabBar } from "./HorizontalTabBar";
import { useTabSystem } from "../../state/useTabSystem";

export function TabBar() {
  const { settings } = useTabSystem();
  if (settings.tabLayout === "vertical") return null;
  return <HorizontalTabBar />;
}
