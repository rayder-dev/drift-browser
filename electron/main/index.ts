import { app } from "electron";
import path from "node:path";
import { declareAppScheme } from "./app-protocol";
import { registerTabCommands } from "./commands/tabs";
import { BrowserEngine } from "./engine/BrowserEngine";

// The bundle lands in dist-electron/ and the UI built with `vite build --mode electron` in dist-electron/ui.

declareAppScheme();

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  void app.whenReady().then(async () => {
    const engine = new BrowserEngine({
      distDir: path.join(__dirname, "ui"),
      uiPreload: path.join(__dirname, "preload.cjs"),
    });
    registerTabCommands(engine);
    const win = await engine.createWindow();
    if (process.env.DRIFT_SMOKE === "1") {
      const { runSmoke } = await import("./smoke");
      await runSmoke(engine, win);
    }
  });
}

app.on("window-all-closed", () => app.quit());
