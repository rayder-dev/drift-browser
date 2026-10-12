import { ipcMain, type WebContents } from "electron";
import { INVOKE_CHANNEL, type InvokeRequest, type PageKind } from "../../shared/ipc";
import { pageKindOf } from "../security";
import { record, str, type Validator } from "./validate";

/** Who is calling, handed to every handler. */
export interface CallContext {
  sender: WebContents;
  kind: PageKind;
}

export interface CommandDef<A, R> {
  /** Page kinds allowed to call this command. The per-page ACL of the old build. */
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

  /**
   * Runs one call after the four checks: trusted sender frame, page kind,
   * command exists and allows that kind, arguments valid.
   */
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
    return (def.handler as (a: unknown, c: CallContext) => unknown)(args, { sender, kind });
  }

  /** Installs the single IPC channel. `isOurUi` limits it to webContents we created as UI. */
  install(isOurUi: (wc: WebContents) => boolean): void {
    ipcMain.handle(INVOKE_CHANNEL, (e, req: unknown) => {
      if (!isOurUi(e.sender)) throw new Error("ipc: sender is not a browser UI view");
      const frame = e.senderFrame;
      if (!frame) throw new Error("ipc: no sender frame");
      return this.dispatch(e.sender, frame.url, frame === e.sender.mainFrame, req);
    });
  }
}
