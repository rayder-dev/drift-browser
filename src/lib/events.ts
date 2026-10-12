// `listen` for this app's pages, keeping each browser window's chrome and
// overlay to their own events.
//
// Tauri's `listen()` subscribes with target `Any` by default, and an `Any`
// listener hears every event — including ones Rust addresses to a different
// webview with `emit_to`. With one window that never mattered. With a second
// one (a tab dragged out of the strip, see src-tauri/src/browser_window.rs),
// "tab-created" sent to that window's chrome landed in the first window's
// strip too. Subscribing under this webview's own label keeps what is
// addressed elsewhere out, while broadcasts (`app.emit`) still arrive.
//
// Only the chrome and overlay webviews are scoped: the pages shown in tabs
// have always heard everything, and nothing is addressed to them alone.
//
// A wrapper rather than a patch of Tauri's internals: `invoke` there is a
// non-writable property, so rewriting the subscription underneath was not
// possible.
import {
  listen as tauriListen,
  once as tauriOnce,
  type EventCallback,
  type EventName,
  type Options,
  type UnlistenFn,
} from "@tauri-apps/api/event";

function ownLabel(): string | null {
  const internals = (window as unknown as {
    __TAURI_INTERNALS__?: { metadata?: { currentWebview?: { label?: string } } };
  }).__TAURI_INTERNALS__;
  return internals?.metadata?.currentWebview?.label ?? null;
}

/** Whether `label` is a browser window's chrome or overlay. */
export function isWindowScoped(label: string): boolean {
  return (
    label === "main" || label.startsWith("win-") || label === "overlay" || label.startsWith("overlay-win-")
  );
}

function scoped(options?: Options): Options | undefined {
  if (options?.target !== undefined) return options;
  const label = ownLabel();
  if (!label || !isWindowScoped(label)) return options;
  return { ...options, target: label };
}

export function listen<T>(event: EventName, handler: EventCallback<T>, options?: Options): Promise<UnlistenFn> {
  const resolved = scoped(options);
  return resolved ? tauriListen(event, handler, resolved) : tauriListen(event, handler);
}

export function once<T>(event: EventName, handler: EventCallback<T>, options?: Options): Promise<UnlistenFn> {
  const resolved = scoped(options);
  return resolved ? tauriOnce(event, handler, resolved) : tauriOnce(event, handler);
}

export type { UnlistenFn };
