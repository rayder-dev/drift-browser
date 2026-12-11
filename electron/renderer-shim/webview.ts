import { bridge, invoke } from "./core";

class DriftWebviewHandle {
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
