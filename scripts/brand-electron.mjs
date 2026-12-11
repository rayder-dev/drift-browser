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
  const mod = await import("rcedit");
  const rcedit = mod.default?.rcedit ?? mod.default ?? mod.rcedit;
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

export function driftExecutable() {
  const exe = require("electron");
  if (process.platform !== "win32") return exe;
  const link = path.join(path.dirname(exe), "Drift.exe");
  try {
    if (!fs.existsSync(link) || fs.statSync(link).ino !== fs.statSync(exe).ino) {
      fs.rmSync(link, { force: true });
      fs.linkSync(exe, link);
    }
  } catch {
    if (!fs.existsSync(link)) return exe;
  }
  return link;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  brandElectron().then(
    (r) => console.log(`electron executable: ${r}`),
    (e) => {
      console.error("could not brand the electron executable:", e.message);
      process.exit(1);
    },
  );
}
