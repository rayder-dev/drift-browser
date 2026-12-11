import { contextBridge, ipcRenderer, webFrame } from "electron";

const bridge = {
  core: {
    invoke: (cmd: string, args?: unknown): Promise<unknown> => ipcRenderer.invoke("drift:plugin-invoke", { cmd, args }),
  },
};
contextBridge.exposeInMainWorld("__DRIFT__", bridge);

const source = ipcRenderer.sendSync("drift:plugin-source") as string;
if (source) void webFrame.executeJavaScript(source);
