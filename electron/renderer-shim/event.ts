import { bridge, invoke } from "./core";

export interface Event<T> {
  event: string;
  id: number;
  payload: T;
}
export type EventCallback<T> = (event: Event<T>) => void;
export type UnlistenFn = () => void;
export type EventName = string;
export interface Options {
  target?: string | { kind: string; label?: string };
}

const handlers = new Map<string, Set<EventCallback<unknown>>>();
let nextId = 1;
let attached = false;

function attach(): void {
  if (attached) return;
  attached = true;
  bridge().onEvent((e) => {
    for (const h of [...(handlers.get(e.event) ?? [])]) {
      try {
        h({ event: e.event, id: nextId++, payload: e.payload });
      } catch (error) {
        console.error(`a listener of "${e.event}" failed:`, error);
      }
    }
  });
}

export async function listen<T>(event: string, handler: EventCallback<T>, _options?: Options): Promise<UnlistenFn> {
  attach();
  let set = handlers.get(event);
  if (!set) handlers.set(event, (set = new Set()));
  set.add(handler as EventCallback<unknown>);
  return () => {
    set.delete(handler as EventCallback<unknown>);
  };
}

export async function once<T>(event: string, handler: EventCallback<T>, _options?: Options): Promise<UnlistenFn> {
  const off = await listen<T>(event, (e) => {
    off();
    handler(e);
  });
  return off;
}

export async function emit(event: string, payload?: unknown): Promise<void> {
  await invoke("emit_event", { event, payload });
}

export async function emitTo(target: string, event: string, payload?: unknown): Promise<void> {
  await invoke("emit_event_to", { target, event, payload });
}
