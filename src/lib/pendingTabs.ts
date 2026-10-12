import { NEW_TAB_URL, TabInfo } from "./tauriApi";

// A tab shown in the strip the moment the user asks for one, before Rust has
// finished creating its webview. create_tab takes a noticeable beat (well
// over 100ms: a whole WebView2 has to come up), and a strip that only
// changes after it returns reads as a click that did nothing followed by a
// tab snapping in. The placeholder is never made active and never reaches
// Rust — it only exists so the strip can start moving immediately — and
// the real tab takes its place (and its React key) when create_tab returns.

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

/** `tab` standing where `placeholder` stood, animating as the same element. */
function inheritKey(tab: TabInfo, placeholder: TabInfo): TabInfo {
  return { ...tab, renderKey: placeholder.renderKey ?? placeholder.id };
}

/** Resolves the placeholder `pendingId` into the real `tab` create_tab
 * returned. */
export function settlePendingTab(prev: TabInfo[], pendingId: string, tab: TabInfo): TabInfo[] {
  if (prev.some((t) => t.id === tab.id)) return prev.filter((t) => t.id !== pendingId);
  const placeholder = prev.find((t) => t.id === pendingId);
  if (!placeholder) return [...prev, tab];
  return prev.map((t) => (t.id === pendingId ? inheritKey(tab, placeholder) : t));
}

/** Adds a tab announced by `tab-created`, taking over a placeholder that is
 * waiting for it — the event arrives before create_tab's own reply. */
export function adoptCreatedTab(prev: TabInfo[], tab: TabInfo): TabInfo[] {
  if (prev.some((t) => t.id === tab.id)) return prev;
  const placeholder = prev.find((t) => isPendingTabId(t.id) && t.incognito === tab.incognito);
  if (!placeholder) return [...prev, tab];
  return prev.map((t) => (t.id === placeholder.id ? inheritKey(tab, placeholder) : t));
}
