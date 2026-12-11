import { app } from "electron";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { noArgs, record, str } from "../ipc/validate";
import type { ProfilesStore } from "../profiles/profiles";
import { logLine } from "../diagnostics/crashLog";
import { relaunchBrowser } from "../lib/stableExe";
import { flushAll } from "../storage/atomicFile";

let waiting: { left: number; done: () => void; promise: Promise<void> } | null = null;

function flushSessions(engine: BrowserEngine): Promise<void> {
  if (waiting) return waiting.promise;
  const windows = engine.windows.all();
  if (windows.length === 0) return Promise.resolve();
  let done = () => {};
  const promise = new Promise<void>((resolve) => {
    const timer = setTimeout(() => done(), 3000);
    done = () => {
      clearTimeout(timer);
      waiting = null;
      resolve();
    };
  });
  waiting = { left: windows.length, done, promise };
  for (const win of windows) win.send("flush-session", null);
  return promise;
}

function restart(): void {
  logLine("restarting to switch or remove a profile");
  flushAll();
  relaunchBrowser((options) => app.relaunch(options));
  app.exit(0);
}

export function registerProfileCommands(engine: BrowserEngine, profiles: ProfilesStore): { setBeforeRestart(fn: () => Promise<void>): void } {
  const everywhere = ["chrome", "overlay", "internal"] as const;
  let beforeRestart: () => Promise<void> = async () => {};
  const id64 = (raw: unknown) => str(record(raw).id, 64);

  engine.commands.register("list_profiles", { allow: everywhere, validate: noArgs, handler: () => profiles.list() });
  engine.commands.register("get_active_profile", { allow: everywhere, validate: noArgs, handler: () => profiles.activeId() });

  engine.commands.register("create_profile", {
    allow: everywhere,
    validate: (raw) => ({ name: str(record(raw).name, 200) }),
    handler: (a) => profiles.create(a.name),
  });

  engine.commands.register("rename_profile", {
    allow: everywhere,
    validate: (raw) => ({ id: id64(raw), name: str(record(raw).name, 200) }),
    handler: (a) => profiles.rename(a.id, a.name),
  });

  engine.commands.register("remove_profile", {
    allow: everywhere,
    validate: (raw) => ({ id: id64(raw) }),
    handler: async (a) => {
      const wasActive = profiles.activeId() === a.id;
      const removed = profiles.remove(a.id);
      if (removed && wasActive) {
        await flushSessions(engine);
        await beforeRestart().catch(() => undefined);
        restart();
      }
    },
  });

  engine.commands.register("session_flushed", {
    allow: everywhere,
    validate: noArgs,
    handler: () => {
      if (waiting && --waiting.left <= 0) waiting.done();
    },
  });

  engine.commands.register("switch_profile", {
    allow: everywhere,
    validate: (raw) => ({ id: id64(raw) }),
    handler: async (a) => {
      if (!profiles.has(a.id)) throw new Error(`no profile with id "${a.id}"`);
      await flushSessions(engine);
      await beforeRestart().catch(() => undefined);
      profiles.setActive(a.id);
      restart();
    },
  });
  return {
    setBeforeRestart: (fn) => {
      beforeRestart = fn;
    },
  };
}
