import { createContext } from "react";

import { DEFAULT_CATEGORY } from "./categories";

/** Which page of the settings sidebar is open — read by every `Group` in
 * TabSettings.tsx to decide whether its card is on this page.
 *
 * A context rather than a prop threaded through the tree because the cards
 * are nested several components deep in places, and every one of those
 * components would otherwise have to carry a value it has no use for itself.
 *
 * Its own file, not TabSettings.tsx's: a module that exports a component
 * alongside other values makes React Fast Refresh give up on the whole file
 * (`react-refresh/only-export-components`), and this page is one somebody
 * edits with the browser open. */
export const SettingsCategoryContext = createContext<string>(DEFAULT_CATEGORY);
