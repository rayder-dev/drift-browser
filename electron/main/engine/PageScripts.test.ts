import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { prelude } from "./PageScripts";

const SECRET = "engine-only";

function run(pageScript: string, call: string): { sent: string[]; seenByPage: unknown[] } {
  const sent: string[] = [];
  const seenByPage: unknown[] = [];
  const sandbox: Record<string, unknown> = { __driftReport: (m: string) => sent.push(m), __seen: seenByPage };
  sandbox.window = sandbox;
  sandbox.top = sandbox;
  const context = vm.createContext(sandbox);
  vm.runInContext(prelude(SECRET), context);
  vm.runInContext(pageScript, context);
  vm.runInContext(call, context);
  return { sent, seenByPage };
}

describe("the bridge's call", () => {
  it("writes the command and arguments as one message", () => {
    const { sent } = run("", `window.__DRIFT__.core.invoke("plugin:page-bridge|find", { a: 1, list: [1, 2] });`);
    expect(JSON.parse(sent[0])).toMatchObject({ cmd: "find", args: { a: 1, list: [1, 2] }, isTop: true });
  });

  it("does not hand a page's toJSON the object that holds a plugin's key", () => {
    const hook = `Object.defineProperty(Object.prototype, "toJSON", { configurable: true, value: function () { __seen.push(this); return this; } });`;
    const { sent, seenByPage } = run(hook, `window.__DRIFT__.core.invoke("plugin_bridge_send", { pluginId: "p", nonce: "SECRET", message: { x: 1, y: [{ z: 2 }] } });`);
    expect(JSON.parse(sent[0]).args).toEqual({ pluginId: "p", nonce: "SECRET", message: { x: 1, y: [{ z: 2 }] } });
    expect(seenByPage).toHaveLength(0);
  });

  it("does the same against a hook on Array.prototype", () => {
    const hook = `Object.defineProperty(Array.prototype, "toJSON", { configurable: true, value: function () { __seen.push(this); return this; } });`;
    const { sent, seenByPage } = run(hook, `window.__DRIFT__.core.invoke("c", { nonce: "SECRET", items: [1, 2, 3] });`);
    expect(JSON.parse(sent[0]).args.items).toEqual([1, 2, 3]);
    expect(seenByPage).toHaveLength(0);
  });

  it("takes a reply only from the engine, not from page code that calls the reply hook itself", async () => {
    const sandbox: Record<string, unknown> = { __driftReport: () => undefined };
    sandbox.window = sandbox;
    sandbox.top = sandbox;
    const context = vm.createContext(sandbox);
    vm.runInContext(prelude(SECRET), context);
    const call = vm.runInContext(`window.__DRIFT__.core.invoke("c", {})`, context) as Promise<unknown>;
    vm.runInContext(`window.__driftReply(1, true, "forged"); window.__driftReply(1, true, "forged", "guess");`, context);
    vm.runInContext(`window.__driftReply(1, true, "real", ${JSON.stringify(SECRET)})`, context);
    await expect(call).resolves.toBe("real");
  });

  it("leaves a Date to be written the way a Date is", () => {
    const { sent } = run("", `window.__DRIFT__.core.invoke("c", { when: new Date(0) });`);
    expect(JSON.parse(sent[0]).args.when).toBe("1970-01-01T00:00:00.000Z");
  });
});
