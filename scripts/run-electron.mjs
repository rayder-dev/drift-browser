// Starts Electron on this project. Some shells (VS Code's among them) export
// ELECTRON_RUN_AS_NODE=1, which turns Electron into plain Node and makes
// `require("electron")` return a path string; drop it before spawning.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { brandElectron } from "./brand-electron.mjs";

const require = createRequire(import.meta.url);
const electronPath = require("electron");
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

// The engine's executable says "Electron" in Task Manager; give it the browser's name and icon first.
// Not fatal: a locked executable (another copy running) just keeps the old strings until next time.
try {
  await brandElectron();
} catch (e) {
  console.warn("could not brand the electron executable:", e.message);
}

const child = spawn(electronPath, [".", ...process.argv.slice(2)], { stdio: "inherit", env });
child.on("exit", (code) => process.exit(code ?? 1));
