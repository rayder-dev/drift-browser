import { getCurrentWindow } from "@tauri-apps/api/window";

/** The browser starts with this window; others come from dragging a tab
 * out of a strip (see src-tauri/src/browser_window.rs). */
export const MAIN_WINDOW = "main";

/** The browser window this document is in. Every browser window's chrome
 * webview carries the window's own label, so this is also where the chrome
 * that owns this document — a tab page, an overlay panel — listens.
 * Events meant for "the chrome" go here rather than to "main", or a panel in
 * a second window would act on the first one. */
export function windowLabel(): string {
  try {
    return getCurrentWindow().label;
  } catch {
    return MAIN_WINDOW;
  }
}

/** Whether this document is in the window the browser started with. */
export function isMainWindow(): boolean {
  return windowLabel() === MAIN_WINDOW;
}

/** Whether a webview label is a browser window's chrome. */
export function isChromeLabel(label: string): boolean {
  return label === MAIN_WINDOW || label.startsWith("win-");
}
