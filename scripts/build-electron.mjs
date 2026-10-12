// Bundles the Electron main process and the UI preload into dist-electron/.
// Both are CommonJS: Electron's sandboxed preload cannot load ES modules.
import { build } from "esbuild";
import { cpSync } from "node:fs";

const common = {
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node24",
  // adblock-rs is a native module: it is loaded from node_modules at run time, not bundled.
  external: ["electron", "adblock-rs"],
  // The project is "type": "module", so CommonJS output must be .cjs.
  outExtension: { ".js": ".cjs" },
  sourcemap: true,
  // Scripts that run inside pages are kept as .inject.js files and bundled as text.
  loader: { ".inject.js": "text" },
  logLevel: "info",
};

await build({ ...common, entryPoints: { main: "electron/main/index.ts" }, outdir: "dist-electron" });
await build({ ...common, entryPoints: { preload: "electron/preload/ui.ts" }, outdir: "dist-electron" });
// Data the main process reads at run time (ad-block lists and scriptlets).
cpSync("electron/assets", "dist-electron/assets", { recursive: true });
