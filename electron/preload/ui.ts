import { contextBridge, ipcRenderer } from "electron";
import { EVENT_CHANNEL, INVOKE_CHANNEL, type DriftEvent } from "../shared/ipc";

const pageLabel = ipcRenderer.sendSync("drift:label") as string;
if (pageLabel === "main" || pageLabel.startsWith("win-")) {
  window.addEventListener("DOMContentLoaded", () => {
    const style = document.createElement("style");
    style.textContent = "[data-drag-region]{-webkit-app-region:drag}[data-drag-region] *{-webkit-app-region:no-drag}";
    document.head.append(style);
  });
}

contextBridge.exposeInMainWorld("__drift", {
  label: ipcRenderer.sendSync("drift:label") as string,
  windowLabel: ipcRenderer.sendSync("drift:window-label") as string,
  invoke: (cmd: string, args?: unknown): Promise<unknown> =>
    ipcRenderer.invoke(INVOKE_CHANNEL, { cmd, args }).catch((e: unknown) => {
      const message = e instanceof Error ? e.message : String(e);
      throw message.replace(/^Error invoking remote method '[^']*': (?:Error: )?/, "");
    }),
  onEvent: (cb: (e: DriftEvent) => void): (() => void) => {
    const handler = (_: unknown, e: DriftEvent) => cb(e);
    ipcRenderer.on(EVENT_CHANNEL, handler);
    return () => ipcRenderer.removeListener(EVENT_CHANNEL, handler);
  },
});
