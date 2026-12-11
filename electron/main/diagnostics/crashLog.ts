import { app } from "electron";
import fs from "node:fs";
import path from "node:path";

const MAX_BYTES = 1_000_000;

let file: string | null = null;

export function logLine(text: string): void {
  if (!file) return;
  try {
    fs.appendFileSync(file, `${new Date().toISOString()} ${text}\n`);
  } catch {
    void 0;
  }
}

const describe = (value: unknown): string => {
  try {
    if (value instanceof Error) return value.stack ?? value.message;
    if (typeof value === "string") return value;
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
};

export function installCrashLog(dir: string): void {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const current = path.join(dir, "drift.log");
    try {
      if (fs.statSync(current).size > MAX_BYTES) fs.renameSync(current, path.join(dir, "drift.old.log"));
    } catch {
      void 0;
    }
    file = current;
  } catch {
    return;
  }
  logLine(`--- start ${app.getVersion()} ${process.platform} ${process.arch} electron ${process.versions.electron} pid ${process.pid}`);

  for (const level of ["error", "warn"] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      logLine(`${level}: ${args.map(describe).join(" ")}`);
      original(...args);
    };
  }
  process.on("uncaughtException", (error) => {
    logLine(`uncaught exception: ${describe(error)}`);
    console.error(error);
  });
  app.on("render-process-gone", (_e, wc, details) => logLine(`page process gone (${details.reason}, code ${details.exitCode}): ${wc.getURL().slice(0, 120)}`));
  app.on("child-process-gone", (_e, details) => logLine(`${details.type} process gone (${details.reason}, code ${details.exitCode})`));
  app.on("will-quit", () => logLine("--- quit"));
}
