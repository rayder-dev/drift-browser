import { app } from "electron";
import os from "node:os";
import path from "node:path";
import { declareAppScheme } from "./app-protocol";
import { registerTabCommands } from "./commands/tabs";
import { registerSettingsCommands } from "./commands/settings";
import { BrowserEngine } from "./engine/BrowserEngine";
import { SettingsStore } from "./settings/settings";
import { flushAll } from "./storage/atomicFile";

// The bundle lands in dist-electron/ and the UI built with `vite build --mode electron` in dist-electron/ui.

// The smoke test gets a throwaway data folder so it never touches real settings.
if (process.env.DRIFT_SMOKE === "1") {
  app.setPath("userData", path.join(os.tmpdir(), `drift-smoke-${process.pid}`));
}

declareAppScheme();

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  void app.whenReady().then(async () => {
    const engine = new BrowserEngine({
      distDir: path.join(__dirname, "ui"),
      uiPreload: path.join(__dirname, "preload.cjs"),
    });
    const settings = new SettingsStore();
    registerTabCommands(engine);
    registerSettingsCommands(engine, settings);
    const win = await engine.createWindow();
    if (process.env.DRIFT_SMOKE === "1") {
      const { runSmoke } = await import("./smoke");
      await runSmoke(engine, win);
    }
  });
}

// Settings and other stores save in coalesced bursts; write whatever is still queued.
app.on("before-quit", flushAll);
app.on("window-all-closed", () => app.quit());
