// Stand-in for @tauri-apps/api/window. Only what the UI actually calls; each call is a command ported in Phase 3.
import { invoke } from "./core";
import { listen, type UnlistenFn } from "./event";

export interface PhysicalPosition {
  x: number;
  y: number;
}

class DriftWindowHandle {
  constructor(readonly label: string) {}
  isMaximized(): Promise<boolean> {
    return invoke<boolean>("window_is_maximized");
  }
  innerPosition(): Promise<PhysicalPosition> {
    return invoke<PhysicalPosition>("window_inner_position");
  }
  onResized(handler: () => void): Promise<UnlistenFn> {
    return listen("window-resized", handler);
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
  current ??= new DriftWindowHandle("main");
  return current;
}

export function cursorPosition(): Promise<PhysicalPosition> {
  return invoke<PhysicalPosition>("cursor_position");
}
