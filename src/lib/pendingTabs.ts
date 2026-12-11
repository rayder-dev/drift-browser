import { NEW_TAB_URL, TabInfo } from "./ipcApi";

const PREFIX = "pending-";
let counter = 0;

export function isPendingTabId(id: string): boolean {
  return id.startsWith(PREFIX);
}

export function makePendingTab(url: string | undefined, incognito: boolean): TabInfo {
  counter += 1;
  return {
    id: `${PREFIX}${counter}`,
    url: url ?? NEW_TAB_URL,
    title: url ?? "New Tab",
    incognito,
  };
}

function inheritKey(tab: TabInfo, placeholder: TabInfo): TabInfo {
  return { ...tab, renderKey: placeholder.renderKey ?? placeholder.id };
}

export function settlePendingTab(prev: TabInfo[], pendingId: string, tab: TabInfo): TabInfo[] {
  if (prev.some((t) => t.id === tab.id)) return prev.filter((t) => t.id !== pendingId);
  const placeholder = prev.find((t) => t.id === pendingId);
  if (!placeholder) return [...prev, tab];
  return prev.map((t) => (t.id === pendingId ? inheritKey(tab, placeholder) : t));
}

export function adoptCreatedTab(prev: TabInfo[], tab: TabInfo): TabInfo[] {
  if (prev.some((t) => t.id === tab.id)) return prev;
  const placeholder = prev.find((t) => isPendingTabId(t.id) && t.incognito === tab.incognito && t.url.trim() === tab.url);
  if (!placeholder) return [...prev, tab];
  return prev.map((t) => (t.id === placeholder.id ? inheritKey(tab, placeholder) : t));
}
