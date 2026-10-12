import { contextBridge, ipcRenderer } from "electron";
import { EVENT_CHANNEL, INVOKE_CHANNEL, type DriftEvent } from "../shared/ipc";

// A window without a frame is moved by dragging the strips the UI marks `data-tauri-drag-region`.
// Electron does that with a CSS property; what is inside a strip (buttons, tabs) stays clickable.
const pageLabel = ipcRenderer.sendSync("drift:label") as string;
if (pageLabel === "main" || pageLabel.startsWith("win-")) {
  window.addEventListener("DOMContentLoaded", () => {
    const style = document.createElement("style");
    style.textContent = "[data-tauri-drag-region]{-webkit-app-region:drag}[data-tauri-drag-region] *{-webkit-app-region:no-drag}";
    document.head.append(style);
  });
}

// The only surface browser UI pages get. They never see ipcRenderer, and web
// content never gets this script at all (see TabManager.build).
contextBridge.exposeInMainWorld("__drift", {
  // What this page is called: "main"/"win-N" for a window's chrome, "tab-<id>" for a tab's page.
  label: ipcRenderer.sendSync("drift:label") as string,
  invoke: (cmd: string, args?: unknown): Promise<unknown> => ipcRenderer.invoke(INVOKE_CHANNEL, { cmd, args }),
  onEvent: (cb: (e: DriftEvent) => void): (() => void) => {
    const handler = (_: unknown, e: DriftEvent) => cb(e);
    ipcRenderer.on(EVENT_CHANNEL, handler);
    return () => ipcRenderer.removeListener(EVENT_CHANNEL, handler);
  },
});
