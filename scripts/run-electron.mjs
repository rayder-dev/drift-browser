// Starts Electron on this project. Some shells (VS Code's among them) export
// ELECTRON_RUN_AS_NODE=1, which turns Electron into plain Node and makes
// `require("electron")` return a path string; drop it before spawning.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const electronPath = require("electron");
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronPath, [".", ...process.argv.slice(2)], { stdio: "inherit", env });
child.on("exit", (code) => process.exit(code ?? 1));
