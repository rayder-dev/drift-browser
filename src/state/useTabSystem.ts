import { createContext, useContext } from "react";
import type { TabSystemValue } from "./TabSystemContext";

/**
 * The context every part of the chrome reads the tab state through, and the
 * hook that reads it.
 *
 * Split out from `TabSystemContext.tsx` — which is nine hundred lines and the
 * file most often edited while working on tabs — because a module that
 * exports both a component and something else cannot be hot-reloaded on its
 * own: every edit to the provider reloaded the entire window and lost the tab
 * state being worked on. The provider stays there; the two things that are
 * not components live here.
 *
 * The type comes back the other way as a type-only import, which disappears
 * at build time, so there is no cycle at runtime — only the provider imports
 * a *value* from this file.
 */
export const TabSystemContext = createContext<TabSystemValue | null>(null);

export function useTabSystem(): TabSystemValue {
  const ctx = useContext(TabSystemContext);
  if (!ctx) throw new Error("useTabSystem must be used within TabSystemProvider");
  return ctx;
}
