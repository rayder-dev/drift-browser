import { describe, expect, it, vi } from "vitest";
import { answerCall, parseFrameMessage, ShellApi } from "./protocol";

const OWN = "stashes";

function call(extra: Record<string, unknown>) {
  return { kind: "drift-call", callId: 1, method: "storage.get", params: { key: "stashes" }, ...extra };
}

describe("a call from a plugin's page", () => {
  it("is accepted when it names no plugin at all", () => {
    const parsed = parseFrameMessage(call({}), OWN);
    expect(parsed).toEqual({ ok: true, call: { method: "storage.get", callId: 1, key: "stashes" } });
  });

  it("is accepted when it names the shell's own plugin", () => {
    expect(parseFrameMessage(call({ pluginId: OWN }), OWN).ok).toBe(true);
  });

  it("is refused when it names another plugin", () => {
    for (const message of [
      call({ pluginId: "other" }),
      call({ id: "other" }),
      call({ params: { key: "stashes", pluginId: "other" } }),
      call({ params: { key: "stashes", id: "other" } }),
      call({ pluginId: 7 }),
    ]) {
      expect(parseFrameMessage(message, OWN)).toEqual({ ok: false, reason: "message names another plugin" });
    }
  });

  it("never carries an id on to the shell's calls", () => {
    const parsed = parseFrameMessage(call({ pluginId: OWN, params: { key: "k", id: OWN } }), OWN);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(Object.keys(parsed.call).sort()).toEqual(["callId", "key", "method"]);
  });

  it("is refused for a method that does not exist", () => {
    for (const method of ["storage.set", "tabs.open", "invoke", "__proto__", ""]) {
      expect(parseFrameMessage(call({ method }), OWN).ok).toBe(false);
    }
  });

  it("is refused when it is not shaped like a call", () => {
    for (const message of [null, "x", 3, [], {}, { kind: "other" }, call({ kind: "drift-result" })]) {
      expect(parseFrameMessage(message, OWN).ok).toBe(false);
    }
  });

  it("is refused with a bad key or an oversized message", () => {
    expect(parseFrameMessage(call({ params: { key: "" } }), OWN).ok).toBe(false);
    expect(parseFrameMessage(call({ params: { key: 5 } }), OWN).ok).toBe(false);
    expect(parseFrameMessage(call({ params: { key: "k".repeat(201) } }), OWN).ok).toBe(false);
    expect(
      parseFrameMessage(call({ method: "runtime.sendMessage", params: { message: "x".repeat(2_000_000) } }), OWN).ok,
    ).toBe(false);
  });

  it("is refused without a call id", () => {
    expect(parseFrameMessage(call({ callId: undefined }), OWN).ok).toBe(false);
    expect(parseFrameMessage(call({ callId: 1.5 }), OWN).ok).toBe(false);
  });
});

describe("answering a call", () => {
  function api(): ShellApi & { storageGet: ReturnType<typeof vi.fn>; send: ReturnType<typeof vi.fn> } {
    return { storageGet: vi.fn().mockResolvedValue([1]), send: vi.fn().mockResolvedValue({ done: true }) };
  }

  it("reaches Rust only for a call that passed the check", async () => {
    const shell = api();
    const parsed = parseFrameMessage(call({ pluginId: "other" }), OWN);
    if (parsed.ok) await answerCall(parsed.call, shell);
    expect(shell.storageGet).not.toHaveBeenCalled();
    expect(shell.send).not.toHaveBeenCalled();
  });

  it("reads storage and relays messages", async () => {
    const shell = api();
    const read = parseFrameMessage(call({}), OWN);
    const sent = parseFrameMessage(call({ method: "runtime.sendMessage", params: { message: { a: 1 } } }), OWN);
    if (!read.ok || !sent.ok) throw new Error("setup");

    expect(await answerCall(read.call, shell)).toEqual({ kind: "drift-result", callId: 1, ok: true, value: [1] });
    expect(shell.storageGet).toHaveBeenCalledWith("stashes");
    expect(await answerCall(sent.call, shell)).toEqual({ kind: "drift-result", callId: 1, ok: true, value: { done: true } });
    expect(shell.send).toHaveBeenCalledWith({ a: 1 });
  });

  it("turns a refusal from Rust into an error reply", async () => {
    const shell = api();
    shell.storageGet.mockRejectedValue("permission not granted: storage");
    const parsed = parseFrameMessage(call({}), OWN);
    if (!parsed.ok) throw new Error("setup");
    expect(await answerCall(parsed.call, shell)).toEqual({
      kind: "drift-result",
      callId: 1,
      ok: false,
      error: "permission not granted: storage",
    });
  });

  it("gives ready no reply of its own", async () => {
    expect(await answerCall({ method: "ready", callId: null }, api())).toBeNull();
  });
});
