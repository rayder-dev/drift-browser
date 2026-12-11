export const INVOKE_CHANNEL = "drift:invoke";
export const EVENT_CHANNEL = "drift:event";

export const APP_SCHEME = "drift-app";
export const APP_ORIGIN = "drift-app://app";

export type PageKind = "chrome" | "overlay" | "internal";

export interface InvokeRequest {
  cmd: string;
  args: unknown;
}

export interface DriftEvent {
  event: string;
  payload: unknown;
}

export interface TabInfo {
  id: string;
  url: string;
  title: string;
  incognito: boolean;
}
