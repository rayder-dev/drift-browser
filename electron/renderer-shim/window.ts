// Stand-in for @tauri-apps/api/window. Only what the UI actually calls; each call is a command in electron/main/commands/window.ts.
import { bridge, invoke } from "./core";
import { listen, type UnlistenFn } from "./event";

export interface PhysicalPosition {
  x: number;
  y: number;
}

/** What a close handler receives; calling `preventDefault` keeps the window open. */
export interface CloseRequestedEvent {
  preventDefault(): void;
}

class DriftWindowHandle {
  /** The window's name: "main" for the first one, "win-N" for the rest. */
  get label(): string {
    return bridge().label;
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
  /**
   * The window asks the page before it closes. The window stays open while the handler runs;
   * once it finishes without calling `preventDefault`, the window is closed for good.
   */
  onCloseRequested(handler: (event: CloseRequestedEvent) => void | Promise<void>): Promise<UnlistenFn> {
    return listen("window-close-requested", async () => {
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
