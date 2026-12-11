import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface ExeLookup {
  execPath: string;
  tempDir: string;
  env: Record<string, string | undefined>;
  exists: (file: string) => boolean;
}

const systemLookup = (): ExeLookup => ({ execPath: process.execPath, tempDir: os.tmpdir(), env: process.env, exists: (f) => fs.existsSync(f) });

export function isInside(file: string, dir: string): boolean {
  const real = (p: string): string => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return p;
    }
  };
  const norm = (p: string) => (process.platform === "win32" ? path.resolve(real(p)).toLowerCase() : path.resolve(real(p)));
  const rel = path.relative(norm(dir), norm(file));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export function stableExePath(lookup: ExeLookup = systemLookup()): string | null {
  const portable = lookup.env.PORTABLE_EXECUTABLE_FILE;
  if (portable && !isInside(portable, lookup.tempDir) && lookup.exists(portable)) return portable;
  if (!isInside(lookup.execPath, lookup.tempDir)) return lookup.execPath;
  const name = path.basename(lookup.execPath);
  const roots = [lookup.env.LOCALAPPDATA && path.join(lookup.env.LOCALAPPDATA, "Programs"), lookup.env.ProgramFiles, lookup.env["ProgramFiles(x86)"]];
  for (const root of roots) {
    if (!root) continue;
    for (const folder of ["Drift", "drift"]) {
      const candidate = path.join(root, folder, name);
      if (lookup.exists(candidate)) return candidate;
    }
  }
  return null;
}

export function relaunchBrowser(relaunch: (options?: { execPath: string }) => void): void {
  const exe = stableExePath();
  relaunch(exe && exe !== process.execPath ? { execPath: exe } : undefined);
}
