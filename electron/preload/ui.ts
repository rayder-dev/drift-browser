import { contextBridge, ipcRenderer } from "electron";
import { EVENT_CHANNEL, INVOKE_CHANNEL, type DriftEvent } from "../shared/ipc";

// The only surface browser UI pages get. They never see ipcRenderer, and web
// content never gets this script at all (see TabManager.build).
contextBridge.exposeInMainWorld("__drift", {
  invoke: (cmd: string, args?: unknown): Promise<unknown> => ipcRenderer.invoke(INVOKE_CHANNEL, { cmd, args }),
  onEvent: (cb: (e: DriftEvent) => void): (() => void) => {
    const handler = (_: unknown, e: DriftEvent) => cb(e);
    ipcRenderer.on(EVENT_CHANNEL, handler);
    return () => ipcRenderer.removeListener(EVENT_CHANNEL, handler);
  },
});
