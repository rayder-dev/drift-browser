// Gives the engine's executable the browser's name and icon, for runs from source on Windows.
//
// Windows Task Manager names a process after the file description inside its executable, and groups
// the engine's helper processes (renderers, GPU, network) under the main one by that name. Out of the
// box that says "Electron" next to the engine's own icon. A packaged build gets the right strings from
// the packager; this does the same for `npm run electron:start`, once per engine version, by editing
// the resources of node_modules/electron/dist/electron.exe (undone by reinstalling the package).
//   node scripts/brand-electron.mjs
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const NAME = "Drift";

export async function brandElectron() {
  if (process.platform !== "win32") return "skipped (not Windows)";
  const exe = require("electron");
  const marker = path.join(path.dirname(exe), ".drift-branded");
  const version = JSON.parse(fs.readFileSync(path.join(root, "node_modules", "electron", "package.json"), "utf8")).version;
  const icon = path.join(root, "electron", "assets", "icons", "drift.ico");
  const stamp = `${version}:${fs.statSync(icon).size}`;
  if (fs.existsSync(marker) && fs.readFileSync(marker, "utf8") === stamp) return "already branded";
  const { rcedit } = await import("rcedit");
  await rcedit(exe, {
    icon,
    "version-string": {
      ProductName: NAME,
      FileDescription: NAME,
      CompanyName: NAME,
      InternalName: NAME,
      OriginalFilename: `${NAME}.exe`,
      LegalCopyright: NAME,
    },
  });
  fs.writeFileSync(marker, stamp);
  return "branded";
}

// Run directly.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  brandElectron().then(
    (r) => console.log(`electron executable: ${r}`),
    (e) => {
      console.error("could not brand the electron executable:", e.message);
      process.exit(1);
    },
  );
}
