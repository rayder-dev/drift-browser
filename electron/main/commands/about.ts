import { app, shell } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { noArgs } from "../ipc/validate";
import { checkForUpdatesNow, installUpdateNow, onUpdateState, updateState } from "../updater/updater";

const UI = ["internal"] as const;

export interface AboutInfo {
  name: string;
  version: string;
  official: boolean;
  arch: string;
  electron: string;
  chromium: string;
  node: string;
  v8: string;
  os: string;
}

function systemName(): string {
  const release = os.release();
  if (process.platform === "win32") {
    const build = Number(release.split(".")[2]);
    return `${Number.isFinite(build) && build >= 22000 ? "Windows 11" : "Windows 10"} (${release})`;
  }
  if (process.platform === "darwin") return `macOS (${release})`;
  return `${os.type()} ${release}`;
}

export function registerAboutCommands(engine: BrowserEngine): void {
  engine.commands.register("get_about_info", {
    allow: UI,
    validate: noArgs,
    handler: (): AboutInfo => ({
      name: "Drift",
      version: app.getVersion(),
      official: app.isPackaged,
      arch: process.arch,
      electron: process.versions.electron ?? "",
      chromium: process.versions.chrome ?? "",
      node: process.versions.node ?? "",
      v8: process.versions.v8 ?? "",
      os: systemName(),
    }),
  });
  engine.commands.register("get_update_state", { allow: UI, validate: noArgs, handler: () => updateState() });
  engine.commands.register("check_for_updates_now", { allow: UI, validate: noArgs, handler: () => checkForUpdatesNow() });
  engine.commands.register("install_update_now", { allow: UI, validate: noArgs, handler: () => installUpdateNow() });
  engine.commands.register("open_licenses", {
    allow: UI,
    validate: noArgs,
    handler: async () => {
      const copy = path.join(app.getPath("temp"), "Drift-third-party-notices.txt");
      fs.copyFileSync(path.join(__dirname, "assets", "licenses", "THIRD-PARTY-NOTICES.txt"), copy);
      const failure = await shell.openPath(copy);
      if (failure) throw new Error(failure);
    },
  });
  onUpdateState((s) => engine.broadcast("update-state", s));
}
