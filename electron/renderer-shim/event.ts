// Stand-in for @tauri-apps/api/event. One subscription to the bridge, fanned out by event name.
import { bridge, invoke } from "./core";

export interface Event<T> {
  event: string;
  id: number;
  payload: T;
}
export type EventCallback<T> = (event: Event<T>) => void;
export type UnlistenFn = () => void;

const handlers = new Map<string, Set<EventCallback<unknown>>>();
let nextId = 1;
let attached = false;

function attach(): void {
  if (attached) return;
  attached = true;
  bridge().onEvent((e) => {
    for (const h of handlers.get(e.event) ?? []) h({ event: e.event, id: nextId++, payload: e.payload });
  });
}

export async function listen<T>(event: string, handler: EventCallback<T>): Promise<UnlistenFn> {
  attach();
  let set = handlers.get(event);
  if (!set) handlers.set(event, (set = new Set()));
  set.add(handler as EventCallback<unknown>);
  return () => {
    set.delete(handler as EventCallback<unknown>);
  };
}

export async function once<T>(event: string, handler: EventCallback<T>): Promise<UnlistenFn> {
  const off = await listen<T>(event, (e) => {
    off();
    handler(e);
  });
  return off;
}

/** Page-to-page and page-to-main events go through the main process (command `emit_event`, ported in Phase 3). */
export async function emit(event: string, payload?: unknown): Promise<void> {
  await invoke("emit_event", { event, payload });
}

export async function emitTo(target: string, event: string, payload?: unknown): Promise<void> {
  await invoke("emit_event_to", { target, event, payload });
}
