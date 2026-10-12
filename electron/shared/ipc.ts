// Names and shapes shared by main, preload and the renderer shim. No Electron imports here.

export const INVOKE_CHANNEL = "drift:invoke";
export const EVENT_CHANNEL = "drift:event";

/** Origin every browser UI page is served from (see main/app-protocol.ts). */
export const APP_SCHEME = "drift-app";
export const APP_ORIGIN = "drift-app://app";

/** What kind of browser UI page a call comes from. Drives per-command access. */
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
