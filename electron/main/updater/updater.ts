import { app, dialog, type BaseWindow } from "electron";
import { autoUpdater } from "electron-updater";

const FIRST_CHECK_MS = 30_000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

interface UpdaterDeps {
  enabled: () => boolean;
  language: () => "en" | "ru";
  window: () => BaseWindow | undefined;
}

export type UpdateState =
  | { kind: "unavailable" }
  | { kind: "off" }
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "up-to-date" }
  | { kind: "downloading"; version: string; percent: number }
  | { kind: "ready"; version: string }
  | { kind: "error"; message: string };

let state: UpdateState = { kind: "unavailable" };
const listeners: ((s: UpdateState) => void)[] = [];

function setState(next: UpdateState): void {
  state = next;
  for (const fn of listeners) {
    try {
      fn(state);
    } catch (e) {
      console.error("an update state listener failed:", e);
    }
  }
}

export function updateState(): UpdateState {
  return state;
}

export function onUpdateState(fn: (s: UpdateState) => void): void {
  listeners.push(fn);
}

let checkNow: (() => void) | null = null;

export function checkForUpdatesNow(): void {
  checkNow?.();
}

const TEXT = {
  en: {
    title: "Update ready",
    message: (v: string) => `Drift ${v} has been downloaded.`,
    detail: "It is installed when you close the browser. You can also restart now.",
    now: "Restart now",
    later: "Later",
  },
  ru: {
    title: "Обновление готово",
    message: (v: string) => `Drift ${v} скачан.`,
    detail: "Он установится, когда вы закроете браузер. Можно перезапустить прямо сейчас.",
    now: "Перезапустить",
    later: "Позже",
  },
} as const;

export function updatesPossible(): boolean {
  return app.isPackaged && process.env.DRIFT_SMOKE !== "1" && process.env.DRIFT_NO_UPDATE !== "1";
}

export function installUpdateNow(): void {
  if (state.kind === "ready") autoUpdater.quitAndInstall();
}

export function startUpdater(deps: UpdaterDeps): void {
  if (!updatesPossible()) return;
  setState(deps.enabled() ? { kind: "idle" } : { kind: "off" });
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;
  autoUpdater.on("error", (e) => {
    console.warn("update check failed:", e == null ? "unknown" : e.message);
    if (state.kind !== "ready") setState({ kind: "error", message: e == null ? "unknown" : e.message });
  });
  autoUpdater.on("checking-for-update", () => {
    if (state.kind !== "ready" && state.kind !== "downloading") setState({ kind: "checking" });
  });
  autoUpdater.on("update-not-available", () => {
    if (state.kind !== "ready") setState({ kind: "up-to-date" });
  });
  autoUpdater.on("update-available", (info) => {
    if (state.kind !== "ready") setState({ kind: "downloading", version: info.version, percent: 0 });
  });
  autoUpdater.on("download-progress", (p) => {
    if (state.kind === "downloading") setState({ kind: "downloading", version: state.version, percent: Math.max(0, Math.min(100, Math.floor(p.percent))) });
  });
  let askedFor: string | null = null;
  autoUpdater.on("update-downloaded", (info) => {
    setState({ kind: "ready", version: info.version });
    if (askedFor === info.version) return;
    askedFor = info.version;
    const text = TEXT[deps.language()];
    const parent = deps.window();
    const options = { type: "info" as const, title: text.title, message: text.message(info.version), detail: text.detail, buttons: [text.now, text.later], defaultId: 1, cancelId: 1 };
    void (parent ? dialog.showMessageBox(parent as never, options) : dialog.showMessageBox(options)).then((r) => {
      if (r.response === 0) autoUpdater.quitAndInstall();
    });
  });
  const check = (asked = false): void => {
    if (!asked && !deps.enabled()) {
      if (state.kind !== "ready") setState({ kind: "off" });
      return;
    }
    if (state.kind === "checking" || state.kind === "downloading" || state.kind === "ready") return;
    autoUpdater.checkForUpdates().catch((e: Error) => console.warn("update check failed:", e.message));
  };
  checkNow = () => check(true);
  setTimeout(() => check(), FIRST_CHECK_MS).unref();
  setInterval(() => check(), CHECK_EVERY_MS).unref();
}
