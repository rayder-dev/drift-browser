import { ReactNode, useSyncExternalStore } from "react";
import { getUiLanguage, subscribeUiLanguage } from "./index";

/** Re-renders a page's whole tree when the interface language changes.
 *
 * Takes a function rather than `children`: a `children` element is created
 * once by the caller and React skips re-rendering an element it has already
 * seen, so nothing below would pick up the new strings. Calling the function
 * builds the root afresh on each render, and since nothing in the app is
 * memoised, that reaches every component. Deliberately a re-render and not
 * a remount (`key={language}`): the main window creates its startup tabs as
 * it mounts, and remounting it would open them all again. */
export function Localized({ children }: { children: () => ReactNode }) {
  useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
  return <>{children()}</>;
}
