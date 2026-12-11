import { spawn } from "node:child_process";
import { brandElectron, driftExecutable } from "./brand-electron.mjs";

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

try {
  await brandElectron();
} catch (e) {
  console.warn("could not brand the electron executable:", e.message);
}

const child = spawn(driftExecutable(), [".", ...process.argv.slice(2)], { stdio: "inherit", env });
child.on("exit", (code) => process.exit(code ?? 1));
