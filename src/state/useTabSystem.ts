import { createContext, useContext } from "react";
import type { TabSystemValue } from "./TabSystemContext";

export const TabSystemContext = createContext<TabSystemValue | null>(null);

export function useTabSystem(): TabSystemValue {
  const ctx = useContext(TabSystemContext);
  if (!ctx) throw new Error("useTabSystem must be used within TabSystemProvider");
  return ctx;
}
