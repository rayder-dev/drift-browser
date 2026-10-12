import { app } from "electron";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { noArgs, record, str } from "../ipc/validate";
import type { ProfilesStore } from "../profiles/profiles";
import { flushAll } from "../storage/atomicFile";

let sessionFlushed: (() => void) | null = null;

/** Restarts the browser so the newly chosen profile's data folder is the one in use. */
function restart(): void {
  flushAll();
  app.relaunch();
  app.exit(0);
}

export function registerProfileCommands(engine: BrowserEngine, profiles: ProfilesStore): void {
  const everywhere = ["chrome", "overlay", "internal"] as const;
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
    handler: (a) => {
      const wasActive = profiles.activeId() === a.id;
      const removed = profiles.remove(a.id);
      // The profile in use is gone: restart onto the one that took its place.
      if (removed && wasActive) restart();
    },
  });

  // Until the images module is ported no profile has a picture; "none" is a valid answer.
  engine.commands.register("get_profile_avatar", { allow: everywhere, validate: (raw) => ({ id: id64(raw) }), handler: () => null });

  // The page confirms it has saved its open tabs before the restart.
  engine.commands.register("session_flushed", {
    allow: everywhere,
    validate: noArgs,
    handler: () => {
      sessionFlushed?.();
      sessionFlushed = null;
    },
  });

  engine.commands.register("switch_profile", {
    allow: everywhere,
    validate: (raw) => ({ id: id64(raw) }),
    handler: async (a) => {
      if (!profiles.has(a.id)) throw new Error(`no profile with id "${a.id}"`);
      // Ask the windows to save their tabs, wait for the answer for at most three seconds.
      const flushed = new Promise<void>((resolve) => {
        sessionFlushed = resolve;
        setTimeout(resolve, 3000);
      });
      for (const win of engine.windows.all()) win.send("flush-session", null);
      await flushed;
      sessionFlushed = null;
      profiles.setActive(a.id);
      restart();
    },
  });
}
