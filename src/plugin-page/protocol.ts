// What a plugin's page, running in the sandboxed frame, may ask of the shell
// around it (plugin-page.html), and the shell's side of answering.
//
// The page is third-party code. It can say anything over `postMessage`, so
// everything it says is untrusted input:
//
// * Which plugin it is never comes from the message. The shell's own address
//   names the plugin, and the Tauri commands behind these calls take no id at
//   all -- Rust reads it from the tab's committed URL. A message that *claims*
//   an id is therefore refused outright when that id is not the shell's own:
//   there is no legitimate reason to send one, and one that names another
//   plugin is an attempt to speak for it.
// * Only the methods listed here exist.
// * Nothing of the message is passed on except the validated fields.

export const THEME_VARS = [
  "--bg-app",
  "--bg-tabbar-hover",
  "--bg-panel",
  "--border",
  "--border-soft",
  "--text-primary",
  "--text-secondary",
  "--text-tertiary",
  "--accent",
  "--accent-soft",
  "--accent-line",
  "--accent-fg",
  "--on-accent",
  "--shadow-tab",
  "--status-red",
  "--status-yellow",
  "--status-green",
  "--status-blue",
  "--status-brown",
  "--font-ui",
  "--font-mono",
  "--radius-button",
  "--radius-sm",
  "--radius-pill",
  "--radius-card",
  "--ease-out",
  "--duration-fast",
  "--duration-base",
  "--duration-slow",
] as const;

const MAX_KEY_LENGTH = 200;
const MAX_MESSAGE_CHARS = 1024 * 1024;

export type FrameCall =
  | { method: "ready"; callId: number | null }
  | { method: "storage.get"; callId: number; key: string }
  | { method: "runtime.sendMessage"; callId: number; message: unknown };

export type ParsedFrameMessage = { ok: true; call: FrameCall } | { ok: false; reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Checks one message from the framed page. `ownPluginId` is the id the shell
 * took from its own address.
 */
export function parseFrameMessage(raw: unknown, ownPluginId: string): ParsedFrameMessage {
  if (!isRecord(raw) || raw.kind !== "drift-call") {
    return { ok: false, reason: "not a plugin call" };
  }
  const params = isRecord(raw.params) ? raw.params : {};
  // A claim to be some other plugin, anywhere a claim could be made.
  for (const claimed of [raw.pluginId, raw.id, params.pluginId, params.id]) {
    if (claimed !== undefined && claimed !== ownPluginId) {
      return { ok: false, reason: "message names another plugin" };
    }
  }

  const callId = Number.isInteger(raw.callId) ? (raw.callId as number) : null;
  switch (raw.method) {
    case "ready":
      return { ok: true, call: { method: "ready", callId } };
    case "storage.get": {
      if (callId === null) return { ok: false, reason: "missing call id" };
      const key = params.key;
      if (typeof key !== "string" || key.length === 0 || key.length > MAX_KEY_LENGTH) {
        return { ok: false, reason: "bad storage key" };
      }
      return { ok: true, call: { method: "storage.get", callId, key } };
    }
    case "runtime.sendMessage": {
      if (callId === null) return { ok: false, reason: "missing call id" };
      let size = 0;
      try {
        size = JSON.stringify(params.message ?? null).length;
      } catch {
        return { ok: false, reason: "message is not plain data" };
      }
      if (size > MAX_MESSAGE_CHARS) return { ok: false, reason: "message is too large" };
      return { ok: true, call: { method: "runtime.sendMessage", callId, message: params.message ?? null } };
    }
    default:
      return { ok: false, reason: "unknown method" };
  }
}

/** The shell's two ways into Rust. Neither takes a plugin id: Rust reads it
 * from this tab's address. */
export interface ShellApi {
  storageGet: (key: string) => Promise<unknown>;
  send: (message: unknown) => Promise<unknown>;
}

export type FrameReply = { kind: "drift-result"; callId: number; ok: boolean; value?: unknown; error?: string };

/** Answers a validated call. `ready` has no reply of its own: the shell
 * answers it with the init message. */
export async function answerCall(call: FrameCall, api: ShellApi): Promise<FrameReply | null> {
  if (call.method === "ready") return null;
  try {
    const value =
      call.method === "storage.get" ? await api.storageGet(call.key) : await api.send(call.message);
    return { kind: "drift-result", callId: call.callId, ok: true, value: value ?? null };
  } catch (e) {
    return { kind: "drift-result", callId: call.callId, ok: false, error: String(e) };
  }
}
