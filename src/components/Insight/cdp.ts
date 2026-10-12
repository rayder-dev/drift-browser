import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "../../lib/events";
import type { Payload } from "./protocol";

// A client of the tab's DevTools Protocol endpoint, through the Rust bridge
// in src-tauri/src/commands/insight.rs. Methods are plain request/response;
// events arrive in batches as `cdp-events` and are fanned out here to
// whoever asked for them by name.

type Handler = (params: Payload) => void;

/** Not a protocol event: the ad blocker stopped a request (see
 * `devtools-blocked-request` in adblock/webview_filter.rs). */
export const BLOCKED_REQUEST_EVENT = "Drift.requestBlocked";

const routes = new Map<string, Set<Cdp>>();
let routing = false;

function startRouting() {
  if (routing) return;
  routing = true;
  void listen<{ id: string; events: { method: string; params: Payload }[] }>("cdp-events", (event) => {
    routes.get(event.payload.id)?.forEach((cdp) => cdp.dispatch(event.payload.events));
  });
  void listen<{ id: string; url: string; requestType: string }>("devtools-blocked-request", (event) => {
    routes
      .get(event.payload.id)
      ?.forEach((cdp) => cdp.dispatch([{ method: BLOCKED_REQUEST_EVENT, params: event.payload }]));
  });
}

export class Cdp {
  private handlers = new Map<string, Set<Handler>>();
  private alive = true;

  constructor(readonly tabId: string) {
    startRouting();
    const set = routes.get(tabId) ?? new Set();
    set.add(this);
    routes.set(tabId, set);
  }

  get attached(): boolean {
    return this.alive;
  }

  send<T = Payload>(method: string, params: object = {}): Promise<T> {
    if (!this.alive) return Promise.reject(new Error("detached"));
    return invoke<T>("cdp_send", { id: this.tabId, method, params });
  }

  /** `send`, for calls whose answer nobody needs — a failure is not worth
   * reporting either (an element that went away, a page mid-navigation). */
  fire(method: string, params: object = {}): void {
    this.send(method, params).catch(() => {});
  }

  on(method: string, handler: Handler): () => void {
    const set = this.handlers.get(method) ?? new Set();
    set.add(handler);
    this.handlers.set(method, set);
    return () => set.delete(handler);
  }

  /** Asks the page to start sending these events. */
  listen(events: string[]): Promise<void> {
    return invoke("cdp_listen", { id: this.tabId, events });
  }

  dispatch(events: { method: string; params: Payload }[]): void {
    if (!this.alive) return;
    for (const { method, params } of events) {
      this.handlers.get(method)?.forEach((handler) => {
        try {
          handler(params);
        } catch (e) {
          console.error(`devtools: ${method}`, e);
        }
      });
    }
  }

  dispose(): void {
    this.alive = false;
    this.handlers.clear();
    const others = routes.get(this.tabId);
    others?.delete(this);
    // A new session for the same tab may already be listening; its
    // subscriptions are the tab's too.
    if (!others || others.size === 0) void invoke("cdp_unlisten", { id: this.tabId }).catch(() => {});
  }
}

/** A change counter components subscribe to. Models keep their data in
 * plain mutable structures and bump this once per batch of changes, so a
 * page load's hundreds of network events cost one render, not hundreds. */
export class Signal {
  private version = 0;
  private listeners = new Set<() => void>();
  private scheduled = false;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly get = () => this.version;

  /** Announces a change straight away. */
  notify(): void {
    this.version++;
    this.listeners.forEach((listener) => listener());
  }

  /** Announces a change on the next frame, folding everything else that
   * changes before then into the same announcement. */
  notifySoon(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    requestAnimationFrame(() => {
      this.scheduled = false;
      this.notify();
    });
  }
}

export function useSignal(signal: Signal): number {
  return useSyncExternalStore(signal.subscribe, signal.get);
}

/** A single value components can follow. */
export class Store<T> extends Signal {
  constructor(private current: T) {
    super();
  }

  value(): T {
    return this.current;
  }

  set(next: T): void {
    if (Object.is(next, this.current)) return;
    this.current = next;
    this.notify();
  }
}

export function useStore<T>(store: Store<T>): T {
  useSignal(store);
  return store.value();
}
