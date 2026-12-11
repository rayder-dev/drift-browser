import { bridge, invoke } from "./core";
import { listen, type UnlistenFn } from "./event";

export interface PhysicalPosition {
  x: number;
  y: number;
}

export interface CloseRequestedEvent {
  preventDefault(): void;
}

class DriftWindowHandle {
  get label(): string {
    return bridge().windowLabel;
  }
  isMaximized(): Promise<boolean> {
    return invoke<boolean>("window_is_maximized");
  }
  innerPosition(): Promise<PhysicalPosition> {
    return invoke<PhysicalPosition>("window_inner_position");
  }
  toggleMaximize(): Promise<void> {
    return invoke("window_toggle_maximize");
  }
  onResized(handler: () => void): Promise<UnlistenFn> {
    return listen("window-resized", handler);
  }
  onCloseRequested(handler: (event: CloseRequestedEvent) => void | Promise<void>): Promise<UnlistenFn> {
    return listen("window-close-requested", async () => {
      void invoke("window_close_ack").catch(() => {});
      let prevented = false;
      await handler({ preventDefault: () => void (prevented = true) });
      if (!prevented) await invoke("window_destroy");
    });
  }
  close(): Promise<void> {
    return invoke("window_close");
  }
  destroy(): Promise<void> {
    return invoke("window_destroy");
  }
}

export type Window = DriftWindowHandle;

let current: DriftWindowHandle | null = null;

export function getCurrentWindow(): Window {
  current ??= new DriftWindowHandle();
  return current;
}

export function cursorPosition(): Promise<PhysicalPosition> {
  return invoke<PhysicalPosition>("cursor_position");
}
