// Stand-in for @tauri-apps/api/webview. Tabs are WebContentsViews, so the UI only needs an identity.
class DriftWebviewHandle {
  constructor(readonly label: string) {}
}

export type Webview = DriftWebviewHandle;

export function getCurrentWebview(): Webview {
  return new DriftWebviewHandle("main");
}
