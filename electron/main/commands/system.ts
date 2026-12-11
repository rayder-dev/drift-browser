import { app, shell } from "electron";
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import type { HiddenLock } from "../bookmarks/lock";
import type { BrowserEngine } from "../engine/BrowserEngine";
import { showFailure } from "../lib/dialogs";
import { stableExePath } from "../lib/stableExe";
import { tr } from "../ui/text";
import { noArgs, optStr, record, str } from "../ipc/validate";

const run = promisify(execFile);
const UI = ["chrome", "overlay", "internal"] as const;
const APP_NAME = "Drift";
const PROG_ID = "DriftHTML";

export function browserRegistration(exe: string, appArgs = ""): [key: string, name: string | null, data: string][] {
  const start = `"${exe}"${appArgs ? ` ${appArgs}` : ""}`;
  const client = `Software\\Clients\\StartMenuInternet\\${APP_NAME}`;
  const caps = `${client}\\Capabilities`;
  const prog = `Software\\Classes\\${PROG_ID}`;
  const icon = `${exe},0`;
  return [
    [client, null, APP_NAME],
    [`${client}\\DefaultIcon`, null, icon],
    [`${client}\\shell\\open\\command`, null, start],
    [caps, "ApplicationName", APP_NAME],
    [caps, "ApplicationDescription", "Drift browser"],
    [`${caps}\\URLAssociations`, "http", PROG_ID],
    [`${caps}\\URLAssociations`, "https", PROG_ID],
    [prog, null, "Drift HTML Document"],
    [`${prog}\\DefaultIcon`, null, icon],
    [`${prog}\\shell\\open\\command`, null, `${start} "%1"`],
    ["Software\\RegisteredApplications", APP_NAME, caps],
  ];
}

export function registerSystemCommands(engine: BrowserEngine, appLock: HiddenLock, onUnlocked: () => void = () => {}, russian: () => boolean = () => false): void {
  const lockStatus = () => ({ enabled: appLock.isSet(), unlocked: appLock.isOpen(), file: path.join(app.getPath("userData"), "app_lock.json") });
  const lockChanged = () => engine.broadcast("app-lock-changed", lockStatus());
  engine.commands.register("get_app_lock_status", { allow: UI, validate: noArgs, handler: lockStatus });
  engine.commands.register("unlock_app", {
    allow: UI,
    validate: (raw) => ({ password: str(record(raw).password, 1024) }),
    handler: async (a) => {
      const ok = await appLock.unlock(a.password);
      if (ok) {
        lockChanged();
        onUnlocked();
      }
      return ok;
    },
  });
  engine.commands.register("set_app_lock_password", {
    allow: UI,
    validate: (raw) => ({ current: optStr(record(raw).current, 1024), next: optStr(record(raw).next, 1024) }),
    handler: async (a) => {
      await appLock.setPassword(a.current, a.next);
      lockChanged();
    },
  });

  const fraction = (v: unknown): number => {
    if (typeof v !== "number" || !Number.isFinite(v)) throw new Error("expected a fraction");
    return Math.min(1, Math.max(0, v));
  };
  engine.commands.register("set_split_panes", {
    allow: ["chrome"],
    validate: (raw) => {
      const panes = record(raw).panes;
      if (!Array.isArray(panes) || panes.length > 8) throw new Error("expected up to eight panes");
      return {
        panes: panes.map((p) => {
          const r = record(p);
          return { tabId: str(r.tabId, 64), leftFrac: fraction(r.leftFrac), topFrac: fraction(r.topFrac), widthFrac: fraction(r.widthFrac), heightFrac: fraction(r.heightFrac) };
        }),
      };
    },
    handler: (a, ctx) => {
      const win = engine.windowOf(ctx.sender);
      if (!win) throw new Error("no browser window for this caller");
      if (a.panes.length === 0) engine.tabs.clearSplit(win.id);
      else engine.tabs.showSplit(win.id, a.panes);
    },
  });
  engine.commands.register("park_split_panes", {
    allow: ["chrome"],
    validate: (raw) => ({ parked: record(raw).parked === true }),
    handler: (a, ctx) => engine.windowOf(ctx.sender)?.setParked(a.parked),
  });
  engine.commands.register("clear_split_panes", {
    allow: ["chrome"],
    validate: noArgs,
    handler: (_a, ctx) => {
      const win = engine.windowOf(ctx.sender);
      if (win) engine.tabs.clearSplit(win.id);
    },
  });

  engine.commands.register("get_default_browser", {
    allow: UI,
    validate: noArgs,
    handler: async (): Promise<boolean> => {
      try {
        if (process.platform === "win32") {
          const base = "HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations";
          const progId = async (scheme: string): Promise<string> => {
            for (const key of [`${base}\\${scheme}\\UserChoiceLatest\\ProgId`, `${base}\\${scheme}\\UserChoice`]) {
              try {
                const { stdout } = await run("reg.exe", ["query", key, "/v", "ProgId"]);
                const found = /ProgId\s+REG_SZ\s+(\S+)/.exec(stdout);
                if (found?.[1]) return found[1];
              } catch {
                void 0;
              }
            }
            return "";
          };
          return (await progId("http")) === PROG_ID && (await progId("https")) === PROG_ID;
        }
        if (process.platform === "linux") {
          const { stdout } = await run("xdg-settings", ["get", "default-web-browser"]);
          return stdout.trim() === `${app.getName().toLowerCase()}.desktop`;
        }
        return app.isDefaultProtocolClient("https");
      } catch {
        return false;
      }
    },
  });

  engine.commands.register("make_default_browser", {
    allow: UI,
    validate: noArgs,
    handler: async () => {
      try {
        await makeDefault();
      } catch (e) {
        const ru = russian();
        showFailure(tr(ru, "Drift could not be made the main browser"), tr(ru, e instanceof Error ? e.message : String(e)), tr(ru, "OK"));
        throw e;
      }
    },
  });

  const makeDefault = async (): Promise<void> => {
    if (process.platform === "win32") {
      const exe = stableExePath();
      if (!exe) throw new Error("Drift is running from a temporary folder, so the system could not find it later. Install Drift or move its folder first.");
      for (const [key, name, data] of browserRegistration(exe, app.isPackaged ? "" : `"${app.getAppPath()}"`)) {
        await run("reg.exe", ["add", `HKCU\\${key}`, ...(name === null ? ["/ve"] : ["/v", name]), "/t", "REG_SZ", "/d", data, "/f"]);
      }
      await run("reg.exe", ["delete", `HKCU\\Software\\Clients\\StartMenuInternet\\${APP_NAME}\\Capabilities\\FileAssociations`, "/f"]).catch(() => undefined);
      await shell.openExternal(`ms-settings:defaultapps?registeredAppUser=${APP_NAME}`);
    } else if (process.platform === "linux") {
      await run("xdg-settings", ["set", "default-web-browser", `${app.getName().toLowerCase()}.desktop`]);
    } else {
      app.setAsDefaultProtocolClient("http");
      app.setAsDefaultProtocolClient("https");
    }
  };
}
