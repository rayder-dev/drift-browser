import { ReactNode, useSyncExternalStore } from "react";
import { getUiLanguage, subscribeUiLanguage } from "./index";

export function Localized({ children }: { children: () => ReactNode }) {
  useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
  return <>{children()}</>;
}
