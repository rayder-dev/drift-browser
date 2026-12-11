import type { DriftEvent } from "../shared/ipc";

export interface DriftBridge {
  label: string;
  windowLabel: string;
  invoke(cmd: string, args?: unknown): Promise<unknown>;
  onEvent(cb: (e: DriftEvent) => void): () => void;
}

declare global {
  interface Window {
    __drift?: DriftBridge;
  }
}

export function bridge(): DriftBridge {
  if (!window.__drift) throw new Error("browser bridge is not available on this page");
  return window.__drift;
}

export async function invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return (await bridge().invoke(cmd, args)) as T;
}
