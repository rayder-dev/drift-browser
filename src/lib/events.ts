import { listen as ipcListen, once as ipcOnce, type EventCallback, type EventName, type Options, type UnlistenFn } from "@ipc/event";

export function listen<T>(event: EventName, handler: EventCallback<T>, options?: Options): Promise<UnlistenFn> {
  return options ? ipcListen(event, handler, options) : ipcListen(event, handler);
}

export function once<T>(event: EventName, handler: EventCallback<T>, options?: Options): Promise<UnlistenFn> {
  return options ? ipcOnce(event, handler, options) : ipcOnce(event, handler);
}

export type { UnlistenFn };
