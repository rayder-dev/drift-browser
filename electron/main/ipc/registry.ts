import { ipcMain, type WebContents } from "electron";
import { INVOKE_CHANNEL, type InvokeRequest, type PageKind } from "../../shared/ipc";
import { pageKindOf } from "../security";
import { record, str, type Validator } from "./validate";

export interface CallContext {
  sender: WebContents;
  kind: PageKind;
}

export interface CommandDef<A, R> {
  allow: readonly PageKind[];
  validate: Validator<A>;
  handler: (args: A, ctx: CallContext) => R | Promise<R>;
}

type AnyDef = CommandDef<never, unknown>;

export class CommandRegistry {
  private readonly commands = new Map<string, AnyDef>();

  register<A, R>(name: string, def: CommandDef<A, R>): void {
    if (this.commands.has(name)) throw new Error(`duplicate command: ${name}`);
    this.commands.set(name, def as unknown as AnyDef);
  }

  has(name: string): boolean {
    return this.commands.has(name);
  }

  names(): string[] {
    return [...this.commands.keys()].sort();
  }

  async dispatch(sender: WebContents, senderUrl: string, isMainFrame: boolean, req: unknown): Promise<unknown> {
    if (!isMainFrame) throw new Error("ipc: sub-frames may not call commands");
    const kind = pageKindOf(senderUrl);
    if (!kind) throw new Error("ipc: untrusted sender");
    const r = record(req) as unknown as InvokeRequest;
    const cmd = str(r.cmd, 128);
    const def = this.commands.get(cmd);
    if (!def) throw new Error(`ipc: unknown command ${cmd}`);
    if (!def.allow.includes(kind)) throw new Error(`ipc: ${cmd} is not allowed from a ${kind} page`);
    const args = (def.validate as Validator<unknown>)(r.args);
    if (process.env.DRIFT_TRACE && process.env.DRIFT_TRACE.split(",").includes(cmd)) console.log("CMD", cmd, (JSON.stringify(args) ?? "").slice(0, 400));
    const run = def.handler as (a: unknown, c: CallContext) => unknown;
    if (process.env.DRIFT_TIMING !== "1" || process.uptime() > 6) return run(args, { sender, kind });
    const began = performance.now();
    const done = (note: string) => console.info(`[startup]  ${String(Math.round(process.uptime() * 1000)).padStart(5)} ms  cmd ${cmd} ${note} ${(performance.now() - began).toFixed(0)} ms`);
    const out = run(args, { sender, kind });
    if (out instanceof Promise) return out.finally(() => done("async"));
    done("sync");
    return out;
  }

  install(isOurUi: (wc: WebContents) => boolean): void {
    ipcMain.handle(INVOKE_CHANNEL, (e, req: unknown) => {
      if (!isOurUi(e.sender)) throw new Error("ipc: sender is not a browser UI view");
      const frame = e.senderFrame;
      if (!frame) throw new Error("ipc: no sender frame");
      return this.dispatch(e.sender, frame.url, frame === e.sender.mainFrame, req);
    });
  }
}
