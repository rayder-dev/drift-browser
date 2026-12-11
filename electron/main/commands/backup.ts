import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import * as backup from "../backup";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { noArgs, record, str } from "../ipc/validate";
import { pickFile, pickSavePath } from "../lib/dialogs";
import { relaunchBrowser } from "../lib/stableExe";
import type { ProfilesStore } from "../profiles/profiles";
import { forgetPublishedState } from "../sync";
import { flushAll, freezeDeferred, writeAtomic } from "../storage/atomicFile";

const UI = ["chrome", "overlay", "internal"] as const;
const EXTENSION = "driftbackup";
const FILTER = [{ name: "Drift backup", extensions: [EXTENSION] }];

function restart(): void {
  flushAll();
  relaunchBrowser((options) => app.relaunch(options));
  app.exit(0);
}

export function registerBackupCommands(engine: BrowserEngine, profiles: ProfilesStore, profileDir: string, afterRestore: () => void = restart): void {
  let pending: string | null = null;

  const profileName = () => profiles.list().find((p) => p.id === profiles.activeId())?.name ?? "This profile";

  engine.commands.register("profile_backup_summary", { allow: UI, validate: noArgs, handler: () => backup.summary(profileDir) });

  engine.commands.register("export_profile_backup", {
    allow: UI,
    validate: (raw) => ({ password: str(record(raw).password, 1024) }),
    handler: async (a) => {
      const name = profileName();
      const suggested = `${Array.from(name).map((c) => (/[\p{L}\p{N}]/u.test(c) ? c : "-")).join("").toLowerCase()}.${EXTENSION}`;
      const destination = await pickSavePath(suggested, FILTER);
      if (!destination) return null;
      flushAll();
      const bytes = await backup.create(profileDir, name, a.password, app.getVersion());
      try {
        writeAtomic(destination, bytes);
      } catch (e) {
        throw new Error(`Couldn’t save the backup: ${(e as Error).message}`);
      }
      return destination;
    },
  });

  engine.commands.register("inspect_profile_backup", {
    allow: UI,
    validate: (raw) => ({ password: str(record(raw).password, 1024) }),
    handler: async (a) => {
      const file = await pickFile(FILTER);
      if (!file) return null;
      let bytes: Buffer;
      try {
        bytes = fs.readFileSync(file);
      } catch (e) {
        throw new Error(`Couldn’t read that file: ${(e as Error).message}`);
      }
      const manifest = await backup.inspect(a.password, bytes);
      pending = path.resolve(file);
      return { path: file, manifest };
    },
  });

  engine.commands.register("restore_profile_backup", {
    allow: UI,
    validate: (raw) => ({ path: str(record(raw).path, 4096), password: str(record(raw).password, 1024) }),
    handler: async (a) => {
      const allowed = pending;
      pending = null;
      if (allowed === null || allowed !== path.resolve(a.path)) throw new Error("Pick a backup file to inspect before restoring it.");
      let bytes: Buffer;
      try {
        bytes = fs.readFileSync(a.path);
      } catch (e) {
        throw new Error(`Couldn’t read that file: ${(e as Error).message}`);
      }
      flushAll();
      const restored = await backup.restore(profileDir, a.password, bytes);
      forgetPublishedState(profileDir);
      if (afterRestore === restart) freezeDeferred();
      setTimeout(afterRestore, 600).unref();
      return restored;
    },
  });
}
