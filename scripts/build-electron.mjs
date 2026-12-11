import { build } from "esbuild";
import { cpSync } from "node:fs";

const common = {
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node24",
  external: ["electron", "adblock-rs"],
  outExtension: { ".js": ".cjs" },
  sourcemap: true,
  loader: { ".inject.js": "text" },
  logLevel: "info",
};

await build({ ...common, entryPoints: { main: "electron/main/index.ts" }, outdir: "dist-electron" });
const preloadCommon = { ...common, sourcemap: "external" };
await build({ ...preloadCommon, entryPoints: { preload: "electron/preload/ui.ts" }, outdir: "dist-electron" });
await build({ ...preloadCommon, entryPoints: { pluginBg: "electron/preload/pluginBg.ts" }, outdir: "dist-electron" });
cpSync("electron/assets", "dist-electron/assets", { recursive: true });
