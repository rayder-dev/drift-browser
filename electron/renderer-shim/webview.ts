// Stand-in for @tauri-apps/api/webview. Tabs are WebContentsViews, so the UI needs an identity and a focus call.
import { bridge, invoke } from "./core";

class DriftWebviewHandle {
  /** This page's name: "main"/"win-N" for a window's chrome, "tab-<id>" for a tab's page. */
  get label(): string {
    return bridge().label;
  }
  setFocus(): Promise<void> {
    return invoke("webview_set_focus");
  }
}

export type Webview = DriftWebviewHandle;

export function getCurrentWebview(): Webview {
  return new DriftWebviewHandle();
}
